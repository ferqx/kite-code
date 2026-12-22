export function ReferenceLabel({ number, label }: { number?: number; label: string }) {
  return (
    <>
      <svg
        width="16"
        height="16"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        aria-hidden="true"
      >
        <path d="M5 15H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-5l-5 3v-3Z M6 7h8M6 11h5" />
      </svg>
      {number}
      <span>{label}</span>
    </>
  );
}
