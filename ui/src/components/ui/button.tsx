import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 rounded-md border text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:pointer-events-none disabled:opacity-40",
  {
    variants: {
      variant: {
        default: "border-ink bg-ink text-white hover:bg-neutral-800",
        outline: "border-hairline bg-pane text-ink hover:bg-surface",
        ghost: "border-transparent bg-transparent text-soft hover:bg-surface hover:text-ink",
        subtle: "border-hairline bg-surface text-soft hover:bg-neutral-100",
      },
      size: {
        default: "h-9 px-3",
        sm: "h-8 px-2.5 text-xs",
        icon: "size-8 p-0",
      },
    },
    defaultVariants: { variant: "outline", size: "default" },
  },
);

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, asChild = false, ...props }, ref) =>
  asChild ? <Slot className={cn(buttonVariants({ variant, size }), className)} {...props} /> : <button ref={ref} className={cn(buttonVariants({ variant, size }), className)} {...props} />
);
Button.displayName = "Button";
