import { deviceRoute, resolveIdentity } from "@/lib/work/deviceIdentity";
import { handleDeviceRun } from "@/lib/work/deviceRuns";

export async function POST(request: Request, { params }: { params: Promise<{ parts: string[] }> }) {
  const { parts } = await params;
  return deviceRoute(resolveIdentity(request, parts), (device, body) => handleDeviceRun(device, parts, body));
}
