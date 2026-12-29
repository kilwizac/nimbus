import { mount } from 'svelte'
import '@fontsource-variable/geist'
import '@fontsource-variable/newsreader/standard.css'
import './base.css'
import App from './App.svelte'

mount(App, { target: document.getElementById('app')! })
