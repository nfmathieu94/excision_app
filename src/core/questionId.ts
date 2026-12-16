// Guided-question ids (leaf module: no imports, shared by questions.ts, persistence.ts and report.ts).
/** The draft's id (e.g. "B3-quality"), plus ".<toolId>" for tool-card questions (e.g. "A-what.abif"). */
export const QUESTION_ID = /^[A-Z][A-Za-z0-9]*-[A-Za-z0-9-]+(\.[a-z0-9]+)?$/;
