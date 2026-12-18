import type { Config } from 'tailwindcss';
const config: Config = { content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}'], theme: { extend: { colors: { cream:'#fffaf4', orange:'#e98b45', ink:'#3b3028' } } }, plugins: [] };
export default config;
