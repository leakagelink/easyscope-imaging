import { cn } from "@/lib/utils";
import logoFull from "@/assets/hanscope-logo.png";
import logoCompact from "@/assets/hanscope-logo-compact.png";
import logoMark from "@/assets/hanscope-mark.png";

export function LogoMark({ className }: { className?: string }) {
  return <img src={logoMark} alt="HanScope" width={256} height={204} className={cn("h-auto w-10", className)} />;
}

/** With `tagline` the full logo is shown. Without it, a compact one that stays readable in headers. */
export function Logo({ className, tagline }: { className?: string; tagline?: boolean }) {
  return (
    <div className={cn("flex items-center", className)}>
      {tagline ? (
        <img
          src={logoFull}
          alt="HanScope — Smarter Visualization for Better Care"
          width={1200}
          height={248}
          className="h-auto w-full max-w-[300px]"
        />
      ) : (
        <img src={logoCompact} alt="HanScope" width={720} height={156} className="h-9 w-auto" />
      )}
    </div>
  );
}
