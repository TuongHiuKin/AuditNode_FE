import { ButtonHTMLAttributes, forwardRef, ReactNode } from "react";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "outline" | "ghost" | "active";
  size?: "default" | "icon";
  children: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className = "", variant = "primary", size = "default", children, ...props }, ref) => {
    // A disabled button keeps its label readable (at least 4.5:1 against its fill): the old
    // `disabled:opacity-70` blended the primary fill and its label to 3.91:1. The muted surface
    // fill, muted label, border and no shadow still read as unavailable.
    const baseStyles = "inline-flex items-center justify-center gap-2 font-bold rounded-lg transition-all focus:outline-none disabled:cursor-not-allowed disabled:opacity-100 disabled:bg-surface-hover disabled:text-muted-foreground disabled:border disabled:border-border disabled:shadow-none group";
    
    const sizeStyles = {
      default: "px-4 h-[34px] text-sm",
      icon: "p-2.5",
    };

    const variantStyles = {
      primary: "bg-primary hover:bg-primary/90 text-primary-foreground shadow-[0_0_15px_oklch(0.62_0.22_25/0.2)]",
      outline: "bg-surface hover:bg-surface-hover text-foreground border border-border shadow-sm",
      active: "bg-primary/20 border border-primary text-primary-strong shadow-[0_0_15px_rgba(195,57,81,0.2)]",
      ghost: "text-muted-foreground hover:text-primary-strong hover:bg-background",
    };

    return (
      <button
        ref={ref}
        className={cn(baseStyles, sizeStyles[size], variantStyles[variant], className)}
        {...props}
      >
        {children}
      </button>
    );
  }
);

Button.displayName = "Button";
