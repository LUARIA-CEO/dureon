// This fork's own app icon. The component keeps its name so call sites stay unchanged.
export function T3AppIcon(props: { readonly className?: string }) {
  return (
    <svg
      className={props.className}
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect x="1" y="1" width="22" height="22" rx="6" fill="currentColor" opacity="0.14" />
      <path
        d="M12 18.5s-5.5-3.3-5.5-7.2a3.1 3.1 0 0 1 5.5-2 3.1 3.1 0 0 1 5.5 2c0 3.9-5.5 7.2-5.5 7.2Z"
        fill="currentColor"
      />
    </svg>
  );
}
