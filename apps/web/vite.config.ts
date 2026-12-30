import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: {
    // The linked SDK and the web app must share the same Stellar XDR classes.
    dedupe: ['@stellar/stellar-sdk'],
  },
  optimizeDeps: {
    include: ['@stellar/stellar-sdk', '@noble/post-quantum', '@noble/hashes'],
  },
  build: {
    target: 'es2022',
  },
});
