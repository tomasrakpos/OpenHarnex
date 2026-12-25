// Reusable UI primitive dialog; adjust its default appearance and behavior here.
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import * as React from "react";
import { menuFrameClass } from "@/components/ui/menu-frame";
import { cn } from "@/lib/utils";

const Dialog = DialogPrimitive.Root;
const DialogTrigger = DialogPrimitive.Trigger;
const DialogPortal = DialogPrimitive.Portal;
const DialogClose = DialogPrimitive.Close;

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay> & { rise?: boolean }
>(({ className, rise: _rise, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      "dialog-overlay-rise fixed inset-0 z-50 bg-[rgba(4,6,12,0.62)] backdrop-blur-[3px]",
      className,
    )}
    {...props}
  />
));
DialogOverlay.displayName = "DialogOverlay";

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
    hideClose?: boolean;
    variant?: "default" | "corner";
    /** Use the shared corner-menu card frame (border, gradient, shadow, 20px radius). */
    frame?: boolean;
    /** Animate opening and closing smoothly from the bottom up. */
    rise?: boolean;
  }
>(({ className, children, hideClose, variant = "default", frame = false, rise = false, ...props }, ref) => (
  <DialogPortal>
    <DialogOverlay rise={rise} />
    <DialogPrimitive.Content
      ref={ref}
      className={cn(
        frame
          ? cn(
              menuFrameClass,
              // Transform-free centering (inset + margin:auto): a persistent
              // translate(-50%,-50%) keeps the dialog on its own composited
              // layer, which rasterizes the text blurry on DPI-scaled Windows.
              "fixed inset-0 z-50 grid m-auto h-fit w-[min(680px,calc(100vw-2rem))] p-5",
            )
          : variant === "corner"
            ? "fixed inset-0 z-50 grid m-auto h-fit w-[min(760px,calc(100vw-2rem))] rounded-[22px] p-5 cm-surface"
            : "dialog-glass fixed inset-x-0 bottom-0 z-50 grid w-full gap-4 rounded-t-[22px] border border-[var(--border)] p-5 shadow-lg sm:inset-0 sm:m-auto sm:h-fit sm:max-h-[88vh] sm:w-[min(680px,calc(100vw-2rem))] sm:rounded-[20px] sm:p-6",
        frame ? "max-h-[92dvh] overflow-x-hidden overflow-y-auto" : "max-h-[92dvh] overflow-y-auto safe-bottom",
        "dialog-rise",
        className,
      )}
      {...props}
    >
      {children}
      {!hideClose && (
        <DialogPrimitive.Close
          className="absolute right-4 top-4 grid size-8 place-items-center rounded-[10px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--surface-2)] hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ring)]"
          aria-label="Close"
        >
          <X className="size-4" />
        </DialogPrimitive.Close>
      )}
    </DialogPrimitive.Content>
  </DialogPortal>
));
DialogContent.displayName = "DialogContent";

function DialogHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex flex-col gap-1.5 pr-8 text-left", className)} {...props} />;
}

function DialogFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)} {...props} />
  );
}

const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn("text-[17px] font-semibold tracking-tight text-foreground", className)}
    {...props}
  />
));
DialogTitle.displayName = "DialogTitle";

const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn("text-[13px] leading-relaxed text-[var(--muted-foreground)]", className)}
    {...props}
  />
));
DialogDescription.displayName = "DialogDescription";

export {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogClose,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
};
