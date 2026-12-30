export const github = 'https://github.com/Synkaeon';
export const community = [
  { name: 'Telegram', href: 'https://t.me/SynkaeonChat' },
  { name: 'Discord', href: 'https://discord.gg/kRJuWw3cHW' },
  { name: 'X / Twitter', href: 'https://x.com/synkaeon' },
];
// Devices still in bring-up. Released devices come from the OTA repository
// through src/ota.ts and are rendered alongside these on the homepage.
export const devices = [
  { name: 'REDMI K20 Pro', alias: 'Mi 9T Pro', code: 'raphael', oem: 'xiaomi' },
  { name: 'Mi 11', alias: '', code: 'venus', oem: 'xiaomi' },
] as const;
