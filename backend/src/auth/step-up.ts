/**
 * How long a step-up confirmation stays fresh (§4.1.4).
 *
 * Shared by the endpoint that grants it and the guard that checks it, in one
 * place, because the failure mode of them disagreeing is silent: a longer
 * window in the guard than the endpoint advertises means a privilege that
 * outlives what the user was told, and nothing would ever surface it.
 *
 * Ten minutes is long enough to complete a multi-step administrative task and
 * short enough that an unattended screen is not a standing authorisation.
 */
export const STEP_UP_WINDOW_SECONDS = 10 * 60;
export const STEP_UP_WINDOW_MS = STEP_UP_WINDOW_SECONDS * 1000;
