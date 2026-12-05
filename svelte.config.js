import nodeAdapter from '@sveltejs/adapter-node';
import staticAdapter from '@sveltejs/adapter-static';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

const isTauri = !!process.env.TAURI_ENV || !!process.env.TAURI_PLATFORM;

/** @type {import('@sveltejs/kit').Config} */
const config = {
  preprocess: vitePreprocess(),
  kit: {
    adapter: isTauri ? staticAdapter({ fallback: 'index.html', strict: false }) : nodeAdapter(),
  },
};

export default config;
