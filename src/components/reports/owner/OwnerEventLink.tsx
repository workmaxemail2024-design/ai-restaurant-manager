import { Link } from "react-router-dom";
import { useOwnerAccess } from "@/hooks/useOwnerAccess";
import { ownerEventPath } from "@/lib/ownerControls";

/** Shown to the owner only: opens this exact till event on Owner Controls. */
export function OwnerEventLink({ event, className }: { event: { trading_date: string; location_id: string; source_event_key: string }; className?: string }) {
  const { isOwner } = useOwnerAccess();
  if (!isOwner || !event.source_event_key) return null;
  return <Link to={ownerEventPath(event)} className={className ?? "inline-flex min-h-11 items-center text-sm font-medium text-primary underline underline-offset-2"}>Open in Owner Controls</Link>;
}
