/**
 * HANATRA Flow - Enhanced UI Components Library
 * AAA+ Visual Design System with Micro-interactions
 */

import { motion, HTMLMotionProps } from "framer-motion";
import { ReactNode, forwardRef, useState, useEffect, useRef } from "react";

// ============================================================================
// Animation Variants for Consistent Micro-interactions
// ============================================================================

export const fadeIn = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
  transition: { duration: 0.2, ease: "easeOut" },
};

export const slideUp = {
  initial: { opacity: 0, y: 12 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: 8 },
  transition: { duration: 0.25, ease: [0.34, 1.56, 0.64, 1] },
};

export const scaleIn = {
  initial: { opacity: 0, scale: 0.92 },
  animate: { opacity: 1, scale: 1 },
  exit: { opacity: 0, scale: 0.95 },
  transition: { duration: 0.2, ease: "easeOut" },
};

// ============================================================================
// Enhanced Button Component with Multiple Variants
// ============================================================================

interface ButtonProps extends HTMLMotionProps<"button"> {
  variant?: "primary" | "secondary" | "ghost" | "brass" | "danger";
  size?: "sm" | "md" | "lg";
  isLoading?: boolean;
  leftIcon?: ReactNode;
  rightIcon?: ReactNode;
  children: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      variant = "primary",
      size = "md",
      isLoading = false,
      leftIcon,
      rightIcon,
      children,
      className = "",
      disabled,
      ...props
    },
    ref
  ) => {
    const baseStyles =
      "inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-glow)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-1)] disabled:pointer-events-none disabled:opacity-50";

    const variants = {
      primary:
        "bg-[var(--accent)] text-[var(--bg-0)] hover:bg-[var(--accent-strong)] shadow-lg shadow-[var(--accent-dim)]",
      secondary:
        "bg-white/[0.08] text-[var(--fg)] hover:bg-white/[0.12] border border-[var(--line)]",
      ghost:
        "text-[var(--fg-muted)] hover:text-[var(--fg)] hover:bg-white/[0.06]",
      brass:
        "btn-brass glow-soft hover:glow-brass border-glow-hover",
      danger:
        "bg-red-500/10 text-red-400 hover:bg-red-500/20 border border-red-500/20",
    };

    const sizes = {
      sm: "h-8 px-3 text-[11px]",
      md: "h-10 px-4 text-[12px]",
      lg: "h-12 px-6 text-[13px]",
    };

    return (
      <motion.button
        ref={ref}
        className={`${baseStyles} ${variants[variant]} ${sizes[size]} ${className}`}
        whileHover={{ scale: disabled ? 1 : 1.02 }}
        whileTap={{ scale: disabled ? 1 : 0.98 }}
        disabled={disabled || isLoading}
        {...props}
      >
        {isLoading && (
          <motion.div
            className="h-4 w-4 animate-spin"
            style={{
              border: "2px solid currentColor",
              borderBottomColor: "transparent",
              borderRadius: "50%",
            }}
          />
        )}
        {!isLoading && leftIcon && <span className="shrink-0">{leftIcon}</span>}
        <span>{children}</span>
        {!isLoading && rightIcon && <span className="shrink-0">{rightIcon}</span>}
      </motion.button>
    );
  }
);

Button.displayName = "Button";

// ============================================================================
// Enhanced Card Component with Hover Effects
// ============================================================================

interface CardProps extends HTMLMotionProps<"div"> {
  variant?: "default" | "glass" | "elevated" | "interactive";
  padding?: "none" | "sm" | "md" | "lg";
  children: ReactNode;
}

export const Card = forwardRef<HTMLDivElement, CardProps>(
  (
    {
      variant = "default",
      padding = "md",
      children,
      className = "",
      ...props
    },
    ref
  ) => {
    const baseStyles = "rounded-xl overflow-hidden";

    const variants = {
      default: "bg-[var(--bg-2)] border border-[var(--line)]",
      glass: "glass",
      elevated:
        "bg-[var(--bg-2)] shadow-xl shadow-black/20 border border-[var(--line-strong)]",
      interactive:
        "glass-light hover-lift border-glow-hover cursor-pointer",
    };

    const paddings = {
      none: "",
      sm: "p-3",
      md: "p-4",
      lg: "p-6",
    };

    return (
      <motion.div
        ref={ref}
        className={`${baseStyles} ${variants[variant]} ${paddings[padding]} ${className}`}
        initial={false}
        whileHover={variant === "interactive" ? { scale: 1.01 } : undefined}
        {...props}
      >
        {children}
      </motion.div>
    );
  }
);

Card.displayName = "Card";

// ============================================================================
// Enhanced Input Component with Floating Label
// ============================================================================

interface InputProps extends HTMLMotionProps<"input"> {
  label?: string;
  error?: string;
  leftIcon?: ReactNode;
  rightIcon?: ReactNode;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ label, error, leftIcon, rightIcon, className = "", ...props }, ref) => {
    return (
      <div className="w-full">
        {label && (
          <label className="mb-1.5 block text-[11px] font-medium text-[var(--fg-muted)]">
            {label}
          </label>
        )}
        <div className="relative">
          {leftIcon && (
            <div className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--fg-faint)]">
              {leftIcon}
            </div>
          )}
          <motion.input
            ref={ref}
            className={`w-full rounded-lg bg-white/[0.06] px-4 py-2.5 text-[12px] text-[var(--fg)] placeholder:text-[var(--fg-faint)]/60 focus:outline-none focus:ring-2 focus:ring-[var(--accent-glow)] focus:border-transparent transition-all duration-200 border border-[var(--line)] ${
              leftIcon ? "pl-10" : ""
            } ${rightIcon ? "pr-10" : ""} ${error ? "border-red-500/50 focus:ring-red-500/30" : ""} ${className}`}
            {...props}
          />
          {rightIcon && (
            <div className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--fg-faint)]">
              {rightIcon}
            </div>
          )}
        </div>
        {error && (
          <motion.p
            className="mt-1.5 text-[10px] text-red-400"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.15 }}
          >
            {error}
          </motion.p>
        )}
      </div>
    );
  }
);

Input.displayName = "Input";

// ============================================================================
// Enhanced Badge Component
// ============================================================================

interface BadgeProps extends HTMLMotionProps<"span"> {
  variant?: "default" | "success" | "warning" | "danger" | "brass";
  size?: "sm" | "md";
  children: ReactNode;
}

export const Badge = forwardRef<HTMLSpanElement, BadgeProps>(
  ({ variant = "default", size = "md", children, className = "", ...props }, ref) => {
    const variants = {
      default: "bg-white/[0.08] text-[var(--fg-muted)]",
      success: "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20",
      warning: "bg-amber-500/10 text-amber-400 border border-amber-500/20",
      danger: "bg-red-500/10 text-red-400 border border-red-500/20",
      brass: "bg-[var(--accent-dim)] text-[var(--accent-text)] border border-[var(--accent)]/20",
    };

    const sizes = {
      sm: "px-1.5 py-0.5 text-[9px]",
      md: "px-2 py-1 text-[10px]",
    };

    return (
      <motion.span
        ref={ref}
        className={`inline-flex items-center rounded-full font-medium ${variants[variant]} ${sizes[size]} ${className}`}
        initial={{ scale: 0.8, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ type: "spring", stiffness: 500, damping: 30 }}
        {...props}
      >
        {children}
      </motion.span>
    );
  }
);

Badge.displayName = "Badge";

// ============================================================================
// Enhanced Tooltip Component
// ============================================================================

interface TooltipProps {
  content: ReactNode;
  children: ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  delay?: number;
}

export const Tooltip = ({
  content,
  children,
  side = "top",
  delay = 200,
}: TooltipProps) => {
  const [isVisible, setIsVisible] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showTooltip = () => {
    timeoutRef.current = setTimeout(() => setIsVisible(true), delay);
  };

  const hideTooltip = () => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    setIsVisible(false);
  };

  useEffect(() => {
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, []);

  const sideOffsets = {
    top: "bottom-full left-1/2 -translate-x-1/2 mb-2",
    bottom: "top-full left-1/2 -translate-x-1/2 mt-2",
    left: "right-full top-1/2 -translate-y-1/2 mr-2",
    right: "left-full top-1/2 -translate-y-1/2 ml-2",
  };

  return (
    <div
      className="relative inline-block"
      onMouseEnter={showTooltip}
      onMouseLeave={hideTooltip}
    >
      {children}
      {isVisible && (
        <motion.div
          className={`absolute z-50 whitespace-nowrap rounded-md bg-[var(--bg-2)] px-2.5 py-1.5 text-[11px] text-[var(--fg)] shadow-xl border border-[var(--line-strong)] ${sideOffsets[side]}`}
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.95 }}
          transition={{ duration: 0.15 }}
        >
          {content}
        </motion.div>
      )}
    </div>
  );
};

// ============================================================================
// Enhanced Divider Component
// ============================================================================

interface DividerProps {
  orientation?: "horizontal" | "vertical";
  className?: string;
}

export const Divider = ({ orientation = "horizontal", className = "" }: DividerProps) => {
  return (
    <div
      className={`bg-gradient-to-r from-transparent via-[var(--line)] to-transparent ${
        orientation === "horizontal" ? "h-px w-full my-3" : "w-px h-full mx-3"
      } ${className}`}
    />
  );
};

// ============================================================================
// Loading Skeleton Component
// ============================================================================

interface SkeletonProps {
  variant?: "text" | "circular" | "rectangular";
  width?: string | number;
  height?: string | number;
  className?: string;
}

export const Skeleton = ({
  variant = "text",
  width,
  height,
  className = "",
}: SkeletonProps) => {
  const baseStyles = "bg-white/[0.06] animate-shimmer";

  const variants = {
    text: "h-3 rounded",
    circular: "rounded-full",
    rectangular: "rounded-lg",
  };

  return (
    <div
      className={`${baseStyles} ${variants[variant]} ${className}`}
      style={{
        width: width || (variant === "circular" ? height || 40 : "100%"),
        height: height || (variant === "text" ? 12 : variant === "circular" ? 40 : 120),
      }}
    />
  );
};

// ============================================================================
// Enhanced Select/Dropdown Component
// ============================================================================

interface SelectProps extends HTMLMotionProps<"select"> {
  label?: string;
  options: { value: string; label: string }[];
  error?: string;
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(
  ({ label, options, error, className = "", ...props }, ref) => {
    return (
      <div className="w-full">
        {label && (
          <label className="mb-1.5 block text-[11px] font-medium text-[var(--fg-muted)]">
            {label}
          </label>
        )}
        <div className="relative">
          <motion.select
            ref={ref}
            className={`w-full appearance-none rounded-lg bg-white/[0.06] px-4 py-2.5 pr-10 text-[12px] text-[var(--fg)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-glow)] focus:border-transparent transition-all duration-200 border border-[var(--line)] cursor-pointer ${
              error ? "border-red-500/50 focus:ring-red-500/30" : ""
            } ${className}`}
            {...props}
          >
            {options.map((opt) => (
              <option key={opt.value} value={opt.value} className="bg-[var(--bg-1)]">
                {opt.label}
              </option>
            ))}
          </motion.select>
          <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-[var(--fg-faint)]">
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
              <path d="M2 4L6 8L10 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
        </div>
        {error && (
          <motion.p
            className="mt-1.5 text-[10px] text-red-400"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
          >
            {error}
          </motion.p>
        )}
      </div>
    );
  }
);

Select.displayName = "Select";

// ============================================================================
// Toggle Switch Component
// ============================================================================

interface ToggleProps extends HTMLMotionProps<"button"> {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label?: string;
  disabled?: boolean;
}

export const Toggle = forwardRef<HTMLButtonElement, ToggleProps>(
  ({ checked, onCheckedChange, label, disabled = false, className = "", ...props }, ref) => {
    return (
      <motion.button
        ref={ref}
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => !disabled && onCheckedChange(!checked)}
        className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-glow)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-1)] ${
          checked ? "bg-[var(--accent)]" : "bg-[var(--fg-faint)]/30"
        } ${disabled ? "opacity-50 cursor-not-allowed" : ""} ${className}`}
        whileTap={{ scale: disabled ? 1 : 0.95 }}
        {...props}
      >
        <span className="sr-only">{label || "Toggle"}</span>
        <motion.span
          className="pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out"
          animate={{
            x: checked ? 20 : 0,
          }}
          transition={{ type: "spring", stiffness: 500, damping: 30 }}
        />
      </motion.button>
    );
  }
);

Toggle.displayName = "Toggle";

// ============================================================================
// Progress Bar Component
// ============================================================================

interface ProgressBarProps {
  value: number;
  max?: number;
  showLabel?: boolean;
  variant?: "default" | "success" | "warning" | "danger";
  className?: string;
}

export const ProgressBar = ({
  value,
  max = 100,
  showLabel = false,
  variant = "default",
  className = "",
}: ProgressBarProps) => {
  const percentage = Math.min(100, Math.max(0, (value / max) * 100));

  const variants = {
    default: "bg-[var(--accent)]",
    success: "bg-emerald-500",
    warning: "bg-amber-500",
    danger: "bg-red-500",
  };

  return (
    <div className={`w-full ${className}`}>
      <div className="relative h-2 w-full overflow-hidden rounded-full bg-white/[0.08]">
        <motion.div
          className={`h-full ${variants[variant]}`}
          initial={{ width: 0 }}
          animate={{ width: `${percentage}%` }}
          transition={{ duration: 0.5, ease: "easeOut" }}
        />
      </div>
      {showLabel && (
        <motion.div
          className="mt-1.5 flex justify-between text-[10px] text-[var(--fg-faint)]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.2 }}
        >
          <span>{Math.round(percentage)}%</span>
          <span>{value} / {max}</span>
        </motion.div>
      )}
    </div>
  );
};

// ============================================================================
// Avatar Component
// ============================================================================

interface AvatarProps {
  src?: string;
  alt?: string;
  fallback: string;
  size?: "sm" | "md" | "lg";
  className?: string;
}

export const Avatar = ({
  src,
  alt,
  fallback,
  size = "md",
  className = "",
}: AvatarProps) => {
  const [hasError, setHasError] = useState(false);

  const sizes = {
    sm: "h-6 w-6 text-[9px]",
    md: "h-8 w-8 text-[10px]",
    lg: "h-10 w-10 text-[11px]",
  };

  return (
    <div
      className={`relative overflow-hidden rounded-full bg-[var(--bg-2)] border border-[var(--line)] ${sizes[size]} ${className}`}
    >
      {src && !hasError ? (
        <img
          src={src}
          alt={alt || fallback}
          className="h-full w-full object-cover"
          onError={() => setHasError(true)}
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[var(--accent-dim)] to-[var(--bg-2)] text-[var(--accent-text)] font-medium">
          {fallback}
        </div>
      )}
    </div>
  );
};
