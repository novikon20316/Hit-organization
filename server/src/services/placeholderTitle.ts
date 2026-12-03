// src/services/placeholderTitle.ts
//
// A student imported part-way through their project (studentRoster.ts's
// InProgress columns) with no project title in the file gets a placeholder
// named after them — "תזה של …" / "פרויקט של …" — and the project carries
// `titleIsPlaceholder: true` until someone renames it (supervisorController's
// updateSupervisorProject clears it). There is no deadline for the rename,
// but the project cannot END with it: every action that closes a project
// (the four callers of recordProjectCompletion — the closing final approval)
// refuses while the flag is set. Earlier steps all work with the placeholder.

export function placeholderProjectTitles(projectType: 'project' | 'thesis', fullName: string): { titleHe: string; titleEn: string } {
  const name = fullName.trim();
  return projectType === 'thesis'
    ? { titleHe: `תזה של ${name}`, titleEn: `Thesis of ${name}` }
    : { titleHe: `פרויקט של ${name}`, titleEn: `Project of ${name}` };
}

export const PLACEHOLDER_TITLE_BLOCK_HE = 'לא ניתן לאשר סופית: לפרויקט/לתזה עדיין שם זמני. יש לעדכן את השם בכרטיס הפרויקט ואז לאשר.';
export const PLACEHOLDER_TITLE_BLOCK_EN = "Can't give the final approval yet: the project/thesis still has its temporary name. Rename it on the project card, then approve.";

/** True when the project's title is still the import placeholder — the
 *  closing final approval must refuse. */
export function hasPlaceholderTitle(project: FirebaseFirestore.DocumentData | undefined | null): boolean {
  return project?.titleIsPlaceholder === true;
}
