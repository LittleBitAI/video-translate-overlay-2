import '../ui/app.css';
import { mount } from 'svelte';
import Companion from './Companion.svelte';
import { installBridge } from './transport';

// On Android the native WebView's narrow bridge stands in for Tauri IPC; on
// Windows this is a no-op and the page keeps using the app's own invoke.
installBridge();

mount(Companion, { target: document.getElementById('companion')! });
