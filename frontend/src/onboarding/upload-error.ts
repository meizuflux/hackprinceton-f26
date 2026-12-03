/**
 * The backend resolves the investigator model per role, so its `needs_api_key`
 * message names the configured provider and the key to set. Keep that message
 * instead of assuming one provider on the client.
 */
export function uploadErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    const message = error.message.trim();
    if (message) return message;
  }
  return "Upload failed. Try again.";
}
