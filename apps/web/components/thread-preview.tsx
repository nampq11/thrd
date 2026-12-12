const glyphs = [
  'M20.8 8.7c0 4.3-8.8 9.3-8.8 9.3S3.2 13 3.2 8.7a4.5 4.5 0 0 1 8.8-1.2 4.5 4.5 0 0 1 8.8 1.2Z',
  'M20 11a8 8 0 0 1-8 8 8 8 0 0 1-3.7-.9L4 19l.9-4.3A8 8 0 1 1 20 11Z',
  'M4 8h14l-3-3m3 3-3 3M20 16H6l3 3m-3-3 3-3',
  'm3 10 18-7-7 18-3.4-7.6L3 10Zm7.6 3.4L21 3',
];

interface ThreadPreviewProps {
  username: string;
  revision: number;
  text: string;
  media?: { type: 'image' | 'video'; url: string };
}

export function ThreadPreview({ username, revision, text, media }: ThreadPreviewProps) {
  const initial = Array.from(username)[0]?.toUpperCase();
  return (
    <section
      className="min-w-0 md:rounded-box md:border md:border-base-300 md:bg-base-300/40 md:p-5"
      aria-labelledby="preview-title"
    >
      <h2 className="text-lg font-semibold" id="preview-title">
        Xem trước · Phiên bản {revision}
      </h2>
      <p className="mt-0.5 mb-4 text-sm text-base-content/70">Hiển thị nội dung đã lưu.</p>
      <article
        className="rounded-box border border-neutral-300 bg-white text-neutral-950"
        aria-label="Bài viết Threads xem trước"
      >
        <header className="border-b border-neutral-200 py-2.5 text-center font-bold">
          Threads
        </header>
        <div className="grid grid-cols-[2.5rem_minmax(0,1fr)] gap-3 p-4">
          <div className="avatar avatar-placeholder self-start" aria-hidden="true">
            <div className="size-10 rounded-full bg-neutral-950 font-semibold text-white">
              <span>{initial}</span>
            </div>
          </div>
          <div>
            <strong>@{username}</strong>
            <p className="mt-0.5 leading-snug whitespace-pre-wrap">{text}</p>
            {media && /^https?:\/\//i.test(media.url) && (
              <a
                className="btn btn-outline btn-sm mt-3"
                href={media.url}
                target="_blank"
                rel="noreferrer noopener"
              >
                {media.type === 'image' ? 'Xem ảnh đính kèm' : 'Xem video đính kèm'}
              </a>
            )}
            <div className="mt-3.5 flex flex-wrap gap-3.5 text-neutral-700" aria-hidden="true">
              {glyphs.map((path) => (
                <svg
                  className="size-5"
                  key={path}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.65"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d={path} />
                </svg>
              ))}
            </div>
          </div>
        </div>
      </article>
    </section>
  );
}
