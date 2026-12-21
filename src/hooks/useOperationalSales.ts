import { useQuery } from "@tanstack/react-query";
import { useRestaurant } from "@/contexts/RestaurantContext";
import { loadOperationalSales } from "@/lib/operationalSalesLoader";

/** The shared operational daily sales read (one row per location + trading day). */
export function useOperationalSales(start: string, end: string, locationId: string | null) {
  const { currentRestaurant } = useRestaurant();
  const restaurantId = currentRestaurant?.id;
  return useQuery({
    queryKey: ["operational-sales", restaurantId, locationId ?? "all", start, end],
    enabled: !!restaurantId && !!start && !!end,
    staleTime: 30_000,
    queryFn: () => loadOperationalSales(restaurantId as string, locationId, start, end),
  });
}
