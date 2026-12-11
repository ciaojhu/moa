import { startApp } from './ui/app.js';
import { registerServiceWorker } from './ui/update.js';

startApp(document.getElementById('app'));
registerServiceWorker();
