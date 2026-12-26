import { getDefaultCurrency } from "@/lib/app-settings";
import { setCurrentCurrency } from "@/lib/format";
import { loadAssignGroups, type AssignBy } from "@/lib/spend-tag-assign";
import { listSpendTags } from "@/lib/spend-tags";
import { AssignView } from "./assign-view";
import { assignHref } from "./people-tab";

export async function AssignTab({ by, from, to }: { by: AssignBy; from: string; to: string }) {
  setCurrentCurrency(await getDefaultCurrency());
  const [groups, tags] = await Promise.all([loadAssignGroups(by), listSpendTags()]);
  return (
    <AssignView
      by={by}
      groups={groups}
      tags={tags.map(({ id, name, color, position }) => ({ id, name, color, position }))}
      backHref={`/reports?${new URLSearchParams({ tab: "people", from, to }).toString()}`}
      hrefs={{ merchant: assignHref("merchant", from, to), category: assignHref("category", from, to) }}
    />
  );
}
