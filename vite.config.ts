import { defineConfig } from 'vite';

// Relative asset paths, so the build works under any sub-path such as https://user.github.io/fire-fighter/.
export default defineConfig({ base: './' });
