import { deviceRoute, resolveIdentity } from "@/lib/work/deviceIdentity";
import { handleChannelDevice } from "@/lib/work/channel";

export function POST(request: Request) {
  return deviceRoute(resolveIdentity(request, { channel: "share" }), (device, body) => handleChannelDevice("share", device, body));
}
