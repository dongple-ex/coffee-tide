import { workRoute } from "@/lib/work/http";
import { defaultBinding } from "@/lib/work/agents";

export function POST(request: Request) { return workRoute(request, defaultBinding, { clean: true }); }
