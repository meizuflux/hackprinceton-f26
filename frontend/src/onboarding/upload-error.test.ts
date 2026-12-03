import { describe, expect, it } from "vitest";
import { ApiError } from "../api/http";
import { uploadErrorMessage } from "./upload-error";

describe("upload error message", () => {
  it("keeps the backend's configured provider and key hint", () => {
    const message = uploadErrorMessage(
      new ApiError(
        400,
        "needs_api_key",
        "live analysis makes billed model calls with google_genai:gemini-3-pro and needs GEMINI_API_KEY on the server; use analysis_mode=replay",
      ),
    );
    expect(message).toContain("GEMINI_API_KEY");
    expect(message).toContain("google_genai");
    expect(message).not.toContain("Anthropic");
  });

  it("falls back for errors without a message", () => {
    expect(uploadErrorMessage(undefined)).toBe("Upload failed. Try again.");
    expect(uploadErrorMessage(new Error("   "))).toBe(
      "Upload failed. Try again.",
    );
  });
});
