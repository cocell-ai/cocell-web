export function chatDevice(id: unknown) {
  if (typeof id === 'string' && id.length <= 24576)
    return /^([\w.-]{1,64})~[\w-]+\.[\w-]{43}$/.exec(id)?.[1];
}
