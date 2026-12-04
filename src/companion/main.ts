import '../ui/app.css';
import { mount } from 'svelte';
import Companion from './Companion.svelte';

mount(Companion, { target: document.getElementById('companion')! });
