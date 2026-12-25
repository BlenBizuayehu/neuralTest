/**
 * Size limits for demo AI requests, shared by the browser transport (which
 * clips input to fit) and the server handler (which enforces them).
 *
 * `text` is larger than `command` because "Explain Output" sends the output of
 * a command block through the natural-language action.
 */
export const AI_LIMITS = {
  text: 2000,
  command: 300,
  stderr: 2000,
  cwd: 200,
  bodyBytes: 8192,
};
