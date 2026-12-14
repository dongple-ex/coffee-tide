import { workRoute } from "@/lib/work/http";
import { listAgents } from "@/lib/work/agents";

export function GET(request: Request) { return workRoute(request, listAgents); }
