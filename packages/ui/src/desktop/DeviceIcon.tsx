export function DeviceIcon({ browser }: { browser: boolean }) {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {browser ? (
        <>
          <rect x="2" y="3.5" width="20" height="17" rx="3" fill="currentColor" fillOpacity=".1" />
          <path d="M2 9h20" />
          <path d="M5.5 6.25h.1m3 0h.1" />
        </>
      ) : (
        <>
          <rect x="2" y="3" width="20" height="14" rx="2.5" fill="currentColor" fillOpacity=".14" />
          <path d="M12 17v4m-4 0h8" />
        </>
      )}
    </svg>
  );
}
