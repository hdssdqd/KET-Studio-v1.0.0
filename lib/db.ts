import { openDB } from 'idb';
import type { StoredProject } from './types';
const DB_NAME='ket-studio-v1';
export async function saveProject(project:StoredProject){ const db=await openDB(DB_NAME,1,{upgrade(db){if(!db.objectStoreNames.contains('projects'))db.createObjectStore('projects',{keyPath:'id'});}}); await db.put('projects',project); }
export async function loadProject(id='main'):Promise<StoredProject|undefined>{ const db=await openDB(DB_NAME,1,{upgrade(db){if(!db.objectStoreNames.contains('projects'))db.createObjectStore('projects',{keyPath:'id'});}}); return db.get('projects',id); }
