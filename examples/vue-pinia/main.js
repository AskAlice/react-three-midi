import { createPinia } from 'pinia';
import { midiPlugin } from 'react-three-midi/vue';
import { createApp } from 'vue';
import '../shared/demo.css';
import App from './App.vue';
import { player } from './stores';

createApp(App).use(createPinia()).use(midiPlugin(player)).mount('#app');
