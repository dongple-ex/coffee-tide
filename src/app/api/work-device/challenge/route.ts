import { deviceRoute, resolveIdentity } from "@/lib/work/deviceIdentity";

export function POST(request: Request) {
  return deviceRoute(resolveIdentity(request, "challenge"));
}
