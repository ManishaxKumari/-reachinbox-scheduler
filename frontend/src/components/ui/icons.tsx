import type { SVGProps } from "react";

// A handful of 1.75px-stroke icons, drawn inline so there is no icon library to ship.
// They take the text colour (currentColor) and are hidden from screen readers by default.
type IconProps = SVGProps<SVGSVGElement>;

function Icon({ children, ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={16}
      height={16}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  );
}

export const CheckIcon = (p: IconProps) => <Icon {...p}><path d="M5 12.5l4.5 4.5L19 7.5" /></Icon>;
export const CloseIcon = (p: IconProps) => <Icon {...p}><path d="M6 6l12 12M18 6L6 18" /></Icon>;
export const AlertIcon = (p: IconProps) => (
  <Icon {...p}><path d="M12 8v5M12 16.5v.01" /><circle cx="12" cy="12" r="9" /></Icon>
);
export const InfoIcon = (p: IconProps) => (
  <Icon {...p}><path d="M12 11v5M12 7.5v.01" /><circle cx="12" cy="12" r="9" /></Icon>
);
export const InboxIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 13l2.2-6.6A2 2 0 018.1 5h7.8a2 2 0 011.9 1.4L20 13" />
    <path d="M4 13v4a2 2 0 002 2h12a2 2 0 002-2v-4h-4.5a3.5 3.5 0 01-7 0H4z" />
  </Icon>
);
export const PlusIcon = (p: IconProps) => <Icon {...p}><path d="M12 5v14M5 12h14" /></Icon>;
