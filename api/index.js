// Single Vercel Function: serves the REST API and the /ws WebSocket (see vercel.json rewrites).
import { createApp } from '../server/app.js';

export default createApp();
