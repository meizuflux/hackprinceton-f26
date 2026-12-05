import { useState } from "react";
import { Camera, ImageOff, Play } from "lucide-react";
import { api } from "../api/client";
import type { MediaInfo } from "../api/types";
import {
  formatDuration,
  mediaAlt,
  mediaKindLabel,
  videoSrc,
} from "./media-card";

/** Photo or video thumbnail for evidence pins and story cards. */
export function MediaFrame({
  media,
  caseId,
  label,
  compact = false,
}: {
  media: MediaInfo;
  caseId?: string;
  label: string;
  compact?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const url =
    caseId !== undefined
      ? api.evidenceFileUrl(caseId, media.evidenceId, { inline: true })
      : undefined;
  const duration = formatDuration(media.durationS);
  const KindIcon = media.kind === "video" ? Play : Camera;

  if (compact) {
    return (
      <span className={`story-card-thumb is-${media.kind}`}>
        {url && !failed ? (
          media.kind === "video" ? (
            <video
              src={videoSrc(url, media.durationS)}
              preload="metadata"
              muted
              playsInline
              draggable={false}
              aria-label={mediaAlt(label, media.kind)}
              onError={() => setFailed(true)}
            />
          ) : (
            <img
              src={url}
              alt={mediaAlt(label, media.kind)}
              loading="lazy"
              decoding="async"
              draggable={false}
              onError={() => setFailed(true)}
            />
          )
        ) : (
          <span
            className="story-card-thumb-missing"
            role="img"
            aria-label="Media unavailable"
          >
            <ImageOff size={13} aria-hidden="true" />
          </span>
        )}
        {media.kind === "video" && url && !failed && (
          <span className="story-card-thumb-play" aria-hidden="true">
            <Play size={10} fill="currentColor" strokeWidth={0} />
          </span>
        )}
      </span>
    );
  }

  return (
    <div className={`pin-media is-${media.kind}`}>
      {url && !failed ? (
        media.kind === "video" ? (
          <video
            src={videoSrc(url, media.durationS)}
            preload="metadata"
            muted
            playsInline
            draggable={false}
            aria-label={mediaAlt(label, media.kind)}
            onError={() => setFailed(true)}
          />
        ) : (
          <img
            src={url}
            alt={mediaAlt(label, media.kind)}
            loading="lazy"
            decoding="async"
            draggable={false}
            onError={() => setFailed(true)}
          />
        )
      ) : (
        <span
          className="pin-media-missing"
          role="img"
          aria-label="Media unavailable"
        >
          <ImageOff size={22} aria-hidden="true" />
          <span>Preview unavailable</span>
        </span>
      )}
      <span className="pin-media-kind">
        <KindIcon size={11} strokeWidth={2.4} aria-hidden="true" />
        {mediaKindLabel(media.kind)}
      </span>
      {media.kind === "video" && url && !failed && (
        <span className="pin-media-play" aria-hidden="true">
          <Play size={16} fill="currentColor" strokeWidth={0} />
        </span>
      )}
      {media.kind === "video" && duration && (
        <span className="pin-media-duration">{duration}</span>
      )}
    </div>
  );
}
