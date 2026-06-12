import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [react()],
	// Bulletin+DotNS serves from a content root, not a domain root.
	base: "./",
});
