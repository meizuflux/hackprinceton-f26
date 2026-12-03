/**
 * ZIP uploads are switched off for the HackPrinceton demo: the fictional Kestrel case is the
 * only entry point. The upload flow stays in the code; set this to true to bring it back on
 * the landing page, the project manager and /projects/new.
 */
export const UPLOADS_ENABLED = false;

/** The backend's fixed case ID for the fictional Kestrel demo (`POST /demo`). */
export const DEMO_CASE_ID = "kestrel-demo";

/** Shown beside every disabled upload control. */
export const UPLOADS_OFF_REASON = "Uploads are off for the HackPrinceton demo.";
