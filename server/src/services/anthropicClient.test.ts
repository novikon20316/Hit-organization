// Run: node --import tsx --test src/services/anthropicClient.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import { isCreditError } from './anthropicClient.js';

const apiError = (status: number, type: string, message: string) =>
  Anthropic.APIError.generate(status, { type: 'error', error: { type, message } }, undefined, {});

test('only an empty balance counts as out of credit', () => {
  assert.equal(isCreditError(apiError(400, 'invalid_request_error', 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing')), true);
  assert.equal(isCreditError(apiError(400, 'invalid_request_error', 'max_tokens: must be greater than 0')), false);
  assert.equal(isCreditError(apiError(401, 'authentication_error', 'invalid x-api-key')), false);
  assert.equal(isCreditError(apiError(529, 'overloaded_error', 'Overloaded')), false);
  assert.equal(isCreditError(new Error('Connection error.')), false);
});
