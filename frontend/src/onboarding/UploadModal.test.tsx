import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { UploadModal } from "./UploadModal";

describe("UploadModal mock disclosure", () => {
  it("discloses that ZIP contents are not read or uploaded in mock mode", () => {
    const html = renderToStaticMarkup(
      <UploadModal
        projectName=""
        file={null}
        error=""
        uploading={false}
        confirmOpen={false}
        llmLive={false}
        progress={undefined}
        statusError={false}
        readyCaseId={undefined}
        openingCase={false}
        onOpenCase={() => {}}
        onClose={() => {}}
        onRetryStatus={() => {}}
        onProjectNameChange={() => {}}
        onFileChange={() => {}}
        onShowConfirm={() => {}}
        onUpload={() => {}}
      />,
    );
    expect(html).toContain("ZIP contents are not read or uploaded");
  });
});
