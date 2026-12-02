// Application entry point (loaded by index.html): starts the shell, which handles routing, the navbar and the refresh loop
// (core/app.js). The color mode is applied by Tabler's theme script before this runs.
import { start, watchSession } from './core/app.js';

start();
watchSession();
