import { useMemo } from "react";
import { DateRangeSelector } from "@/components/DateRangeSelector";
import { useDateRange } from "@/contexts/DateRangeContext";
import { useLocation } from "@/contexts/LocationContext";
import { useRestaurant } from "@/contexts/RestaurantContext";
import { useLocations } from "@/hooks/useLocations";
import { usePermissions } from "@/hooks/usePermissions";
import { RemovedItemsView } from "./RemovedItemsView";
import { loadEventOrder, loadTillEvents } from "./loadTillEvents";

const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

/** Reports → Removed Items. Read-only; uses the same POS-view permission and row security as Voids and Refunds. */
export function RemovedItemsRegister() {
  const { currentRestaurant } = useRestaurant();
  const { selectedLocationId } = useLocation();
  const { startDate, endDate } = useDateRange();
  const { data: locations = [] } = useLocations();
  const { hasPermission } = usePermissions();
  const rid = currentRestaurant?.id;
  const allowed = hasPermission("pos", "view");
  const scopeIds = useMemo(() => selectedLocationId ? [selectedLocationId] : locations.map((l) => l.id), [selectedLocationId, locations]);
  if (!allowed) return <p>POS viewing permission is required to see removed items and till login comparisons.</p>;
  return <RemovedItemsView
    key={`${rid}|${selectedLocationId ?? "all"}`}
    storageKey={`removed:${rid ?? "none"}`}
    queryKey={["removed-items", rid, selectedLocationId ?? "all"]}
    enabled={!!rid}
    load={(start, end) => loadTillEvents(rid!, selectedLocationId ?? null, start, end)}
    loadOrder={(event) => loadEventOrder(rid!, event)}
    locations={locations} scopeIds={scopeIds} startDate={startDate} endDate={endDate} today={todayIso()}
    rangeControl={<DateRangeSelector weekStartsOn={1} />}
  />;
}
