import { registerAs } from "@nestjs/config";
import { SERVER_SECURITY_CFG } from "@nathapp/nestjs-common";
export default registerAs(SERVER_SECURITY_CFG, () => ({
  useHelmet: true,
  useCors: false,
}));
