import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useRestaurant } from "@/contexts/RestaurantContext";

/** True only for an active member whose role is the Owner role with full access. Used for Owner Controls and links to it. */
export function useOwnerAccess() {
  const { currentRestaurant, user, permissions } = useRestaurant() as any;
  const q = useQuery({
    queryKey: ["owner-access", currentRestaurant?.id, user?.id],
    enabled: !!currentRestaurant?.id && !!user?.id, staleTime: 60000,
    queryFn: async () => {
      const r = await supabase.from("user_restaurants").select("is_active, roles ( name, permissions )").eq("restaurant_id", currentRestaurant.id).eq("user_id", user.id).maybeSingle();
      if (r.error) throw r.error;
      const role = (r.data as any)?.roles;
      return r.data?.is_active === true && role?.name === "Owner" && role?.permissions?.full_access === true;
    },
  });
  return { isOwner: q.data === true && permissions?.full_access === true, isLoading: q.isLoading, isError: q.isError };
}
