/**
 * The phone's status bar in the habit tracker: static, so it is server markup
 * the demo draws as is (LabDemoProps `chrome`), not code in the demo's chunk.
 */
export function StatusBar() {
  return (
    <div className="flex items-center justify-between px-[1.375rem] pt-[0.625rem] text-[0.75rem] leading-4 font-bold">
      <span>9:41</span>
      <svg
        aria-hidden="true"
        width="22"
        height="10"
        viewBox="0 0 22 10"
        fill="none"
      >
        <rect x="0.5" y="0.5" width="18" height="9" rx="2" stroke="#17201C" />
        <rect x="2" y="2" width="12" height="6" rx="1" fill="#17201C" />
        <rect x="19.5" y="3" width="1.5" height="4" rx="0.5" fill="#17201C" />
      </svg>
    </div>
  );
}
