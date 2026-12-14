import { workRoute } from "@/lib/work/http";
import { grant } from "@/lib/work/grants";

export function POST(request: Request) { return workRoute(request, grant, { status: 201 }); }
