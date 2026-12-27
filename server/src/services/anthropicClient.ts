// src/services/anthropicClient.ts
//
// Thin shared wrapper around the Anthropic SDK. Used by feedbackService.ts
// (feedback-chat triage), applicationSuggestionModel.ts (the YES/NO
// suggestion on applications), errorAiAnalysis.ts and assistantService.ts (in-app help chat).
// Every caller must treat a missing/invalid key or a failed call as
// non-fatal — see each service's own fallback behavior.

import Anthropic from '@anthropic-ai/sdk';

const MODEL = 'claude-sonnet-5';

let client: Anthropic | null = null;

// A secret saved from a file or a shell often ends with a newline (or starts
// with a BOM). Neither is legal in an HTTP header, so every call would fail
// with a bare "Connection error." before leaving the server. A real key never
// contains whitespace, so strip all of it (\s includes the BOM).
function getApiKey(): string {
  return (process.env.ANTHROPIC_API_KEY ?? '').replace(/\s/g, '');
}

/**
 * One log line for a failed call, including the underlying network cause that
 * "Connection error." hides. Never log the error object itself: its `cause`
 * can quote the API key.
 */
function describeError(error: unknown): string {
  const status = error instanceof Anthropic.APIError && error.status ? ` ${error.status}` : '';
  const message = error instanceof Error ? error.message : String(error);
  const inner = (error as { cause?: unknown } | null)?.cause;
  const cause = inner instanceof Error ? ` (cause: ${inner.message})` : '';
  return `${status}: ${message}${cause}`.replace(/sk-ant-[\w-]+/g, '*****');
}

/** Anthropic's answer when the account has no prepaid credit left: a 400 (or
 *  a billing_error) that only the message text sets apart. */
export function isCreditError(error: unknown): boolean {
  const e = error as { status?: unknown; message?: unknown } | null;
  return e?.status === 402 || (e?.status === 400 && /credit balance is too low/i.test(String(e.message)));
}

/** Records whether the AI account has credit (services/aiCredit.ts), from the
 *  outcome of a call: its error, or nothing when it worked. Other errors say
 *  nothing about credit. Never throws. */
async function reportAiCredit(error?: unknown): Promise<void> {
  if (error !== undefined && !isCreditError(error)) return;
  try {
    const { noteAiCreditOut, noteAiWorked } = await import('./aiCredit.js');
    await (error === undefined ? noteAiWorked() : noteAiCreditOut());
  } catch (err) {
    console.error('reportAiCredit failed:', err instanceof Error ? err.message : err);
  }
}

/** The smallest possible call, to find out whether the AI works right now. */
export async function pingModel(): Promise<boolean> {
  const anthropic = getClient();
  if (!anthropic) return false;
  try {
    await anthropic.messages.create({ model: 'claude-haiku-5-5', max_tokens: 16, messages: [{ role: 'user', content: 'Reply OK' }] });
  } catch (error) {
    console.error(`pingModel error${describeError(error)}`);
    await reportAiCredit(error);
    return false;
  }
  await reportAiCredit();
  return true;
}

function getClient(): Anthropic | null {
  const apiKey = getApiKey();
  if (!apiKey) return null;
  if (!client) client = new Anthropic({ apiKey });
  return client;
}

/**
 * Sends a single-turn prompt and returns the raw text response, or null if
 * no API key is configured or the call fails. Callers decide the fallback.
 */
export async function askClaude(params: {
  system: string;
  prompt: string;
  maxTokens?: number;
}): Promise<string | null> {
  const anthropic = getClient();
  if (!anthropic) return null;

  try {
    const response = await anthropic.messages.create({
      model: MODEL,
      max_tokens: params.maxTokens ?? 512,
      system: params.system,
      messages: [{ role: 'user', content: params.prompt }],
    });
    void reportAiCredit();
    // Not content[0]: this model thinks by default, and a thinking block
    // then comes before the text.
    const block = response.content.find((b): b is Anthropic.TextBlock => b.type === 'text');
    return block?.text ?? null;
  } catch (error) {
    console.error(`askClaude error${describeError(error)}`);
    await reportAiCredit(error);
    return null;
  }
}

const ASSISTANT_MODEL = 'claude-opus-5-5';

export type AssistantReply =
  | { kind: 'answer'; text: string }
  | { kind: 'refused' };

/**
 * Multi-turn chat for the in-app help assistant. `context` (the role's
 * manual) is the large, stable part of the system prompt and is marked for
 * prompt caching; `instructions` precede it and `language` follows it, so
 * the cached prefix is shared by every user of the same role. Returns null
 * if no API key is configured or the call fails.
 *
 * The installed SDK (0.32.x) predates prompt caching, `output_config` and
 * refusal fallbacks in its types, so those fields are sent through an
 * untyped body — the API reads them regardless of the SDK version.
 */
export async function askAssistantModel(params: {
  instructions: string;
  context: string;
  language: string;
  messages: Anthropic.MessageParam[];
}): Promise<AssistantReply | null> {
  const anthropic = getClient();
  if (!anthropic) return null;

  const body = {
    model: ASSISTANT_MODEL,
    max_tokens: 4000,
    system: [
      { type: 'text', text: params.instructions },
      { type: 'text', text: params.context, cache_control: { type: 'ephemeral' } },
      { type: 'text', text: params.language },
    ],
    messages: params.messages,
    // Short help answers — low effort keeps latency and cost down.
    output_config: { effort: 'low' },
    // On a safety-classifier decline, re-run on a fallback model chosen by
    // the API instead of returning nothing.
    fallbacks: 'default',
  };

  try {
    const response = await anthropic.messages.create(
      body as unknown as Anthropic.MessageCreateParamsNonStreaming,
      { headers: { 'anthropic-beta': 'server-side-fallback-2026-07-01' } },
    );
    void reportAiCredit();
    if ((response.stop_reason as string) === 'refusal') return { kind: 'refused' };
    const text = response.content
      .filter((b): b is Anthropic.TextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('')
      .trim();
    return text ? { kind: 'answer', text } : null;
  } catch (error) {
    console.error(`askAssistantModel error${describeError(error)}`);
    await reportAiCredit(error);
    return null;
  }
}

const ERROR_ANALYSIS_MODEL = 'claude-opus-5-5';

export type StructuredReply =
  | { kind: 'json'; data: unknown }
  | { kind: 'refused' }
  | { kind: 'truncated' };

/**
 * Single-turn call that must come back as JSON matching `schema`
 * (structured outputs, `output_config.format`). Used by the System Health
 * "AI solution" analysis (services/errorAiAnalysis.ts) and the application
 * suggestion (services/applicationSuggestionModel.ts), which attaches a PDF.
 * Returns null if no API key is configured or the call fails.
 */
export async function askStructuredModel(params: {
  system: string;
  prompt: string;
  schema: Record<string, unknown>;
  model?: string;
  /** A PDF for the model to read, placed before the prompt. */
  pdfBase64?: string;
  effort?: 'low' | 'medium' | 'high';
  maxTokens?: number;
}): Promise<StructuredReply | null> {
  const anthropic = getClient();
  if (!anthropic) return null;

  const body = {
    model: params.model ?? ERROR_ANALYSIS_MODEL,
    max_tokens: params.maxTokens ?? 16000,
    system: params.system,
    messages: [{
      role: 'user',
      content: params.pdfBase64
        ? [
            { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: params.pdfBase64 } },
            { type: 'text', text: params.prompt },
          ]
        : params.prompt,
    }],
    output_config: {
      effort: params.effort ?? 'medium',
      format: { type: 'json_schema', schema: params.schema },
    },
    // Stack traces and code can trip a safety classifier (cyber) on benign
    // debugging — re-run on the API's recommended fallback model instead of
    // returning nothing.
    fallbacks: 'default',
  };

  try {
    const response = await anthropic.messages.create(
      body as unknown as Anthropic.MessageCreateParamsNonStreaming,
      { headers: { 'anthropic-beta': 'server-side-fallback-2026-07-01' }, timeout: 170_000 },
    );
    void reportAiCredit();
    if ((response.stop_reason as string) === 'refusal') return { kind: 'refused' };
    if (response.stop_reason === 'max_tokens') return { kind: 'truncated' };
    // The reply didn't match the schema — never use it.
    if ((response.stop_reason as string) === 'schema_enforcement_failed') return null;
    const text = response.content
      .filter((b): b is Anthropic.TextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('')
      .trim();
    if (!text) return null;
    return { kind: 'json', data: JSON.parse(text) };
  } catch (error) {
    console.error(`askStructuredModel error${describeError(error)}`);
    await reportAiCredit(error);
    return null;
  }
}
