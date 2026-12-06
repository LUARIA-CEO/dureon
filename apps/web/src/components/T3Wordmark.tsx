import type { SVGProps } from "react";

// This fork's own mark. It carries no letters, so renaming the product never means redrawing it.
// The component keeps its name so call sites stay unchanged.
export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M12 21.5s-9-5.4-9-11.8a5.1 5.1 0 0 1 9-3.3 5.1 5.1 0 0 1 9 3.3c0 6.4-9 11.8-9 11.8Z"
        fill="currentColor"
      />
    </svg>
  );
}
