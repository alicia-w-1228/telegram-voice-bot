export function isCloudHostedRuntime(env?: Record<string, string | undefined>): boolean;
export function resolveListenHost(
  env?: Record<string, string | undefined>,
  envMap?: Record<string, string | undefined>
): string;
export function isLoopbackHost(host: string): boolean;
