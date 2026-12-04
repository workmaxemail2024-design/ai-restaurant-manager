import { useState } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Download, Mail } from "lucide-react";
import type { ReportType } from "../../../../supabase/functions/_shared/reportEmail";
import { EmailReportDialog } from "./EmailReportDialog";
import { useReportEmailRegistry, type ReportEmailSource } from "./ReportEmailContext";

interface Props {
  tab: string;
  reportType: ReportType;
  restaurantId: string | undefined;
  locationId: string | null;
  /** Sources owned by the page itself (outside the provider's children). */
  localSources?: Record<string, ReportEmailSource>;
}

export function ReportExportMenu({ tab, reportType, restaurantId, locationId, localSources }: Props) {
  const registry = useReportEmailRegistry();
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<ReportEmailSource | undefined>();
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" className="h-10 gap-2"><Download className="h-4 w-4" />Export</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem className="min-h-11 gap-2" onSelect={() => { setSource(localSources?.[tab] ?? registry?.current.get(tab)); setOpen(true); }}>
            <Mail className="h-4 w-4" />Email report…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {/* Remount per open so recipients/preview never leak between reports. */}
      {open && <EmailReportDialog open={open} onOpenChange={setOpen} reportType={reportType} source={source} restaurantId={restaurantId} locationId={locationId} />}
    </>
  );
}
