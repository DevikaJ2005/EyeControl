/**
 * CalibrationStorage
 * Local persistent storage for calibration data and user settings using IndexedDB.
 * Zero remote upload, 100% private.
 */

import { CalibrationResult, CalibrationSample, EyeFeatureVector, HeadNeutralPose, UserAccessibilitySettings } from '../types/tracking';
import { GAZE_FEATURE_VERSION } from '../vision/FeatureSchema';

const DB_NAME = 'EyeControlDB';
const DB_VERSION = 1;
const STORE_CALIBRATION = 'calibration';
const STORE_SETTINGS = 'settings';
const RAW_FIELDS: readonly (keyof EyeFeatureVector)[] = [
  'leftIrisX','leftIrisY','rightIrisX','rightIrisY','leftOpenness','rightOpenness',
  'headYaw','headPitch','headRoll','faceCenterX','faceCenterY','faceScale','timestamp',
];

export interface EyeCalibrationContext {
  cameraId: string;
  screenWidth: number;
  screenHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  devicePixelRatio: number;
  captureWidth?: number;
  captureHeight?: number;
}

export function eyeCalibrationContext(cameraId: string): EyeCalibrationContext {
  return { cameraId, screenWidth: window.screen.width, screenHeight: window.screen.height,
    viewportWidth: window.innerWidth, viewportHeight: window.innerHeight, devicePixelRatio: window.devicePixelRatio };
}

export function eyeCalibrationKey(c: EyeCalibrationContext) {
  return 'eye_profile:' + JSON.stringify([c.cameraId,c.screenWidth,c.screenHeight,c.viewportWidth,c.viewportHeight,c.devicePixelRatio]);
}

export function personalDeviceKey(c: EyeCalibrationContext) {
  return JSON.stringify([eyeCalibrationKey(c),c.captureWidth ?? null,c.captureHeight ?? null]);
}

export interface EyeCalibrationRecord {
  context: EyeCalibrationContext;
  model: 'personalized-ridge';
  result: CalibrationResult;
}

export interface LabelledSession {
  id: string;
  context: EyeCalibrationContext;
  result: CalibrationResult;
  training: CalibrationSample[];
  validation: CalibrationSample[];
  rejections: Record<string, number>;
}

export class CalibrationStorage {
  private static dbPromise: Promise<IDBDatabase> | null = null;

  private static getDB(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);

        req.onupgradeneeded = (ev) => {
          const db = (ev.target as IDBOpenDBRequest).result;
          if (!db.objectStoreNames.contains(STORE_CALIBRATION)) {
            db.createObjectStore(STORE_CALIBRATION);
          }
          if (!db.objectStoreNames.contains(STORE_SETTINGS)) {
            db.createObjectStore(STORE_SETTINGS);
          }
        };

        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return this.dbPromise;
  }

  /**
   * Save eye calibration result
   */
  public static async saveEyeCalibration(
    result: CalibrationResult, context?: EyeCalibrationContext,
    labelled?: Pick<LabelledSession, 'training' | 'validation' | 'rejections'>
  ): Promise<void> {
    if (!result.passed || result.featureVersion !== GAZE_FEATURE_VERSION ||
        (context && (result.screenResolution?.width !== context.viewportWidth ||
          result.screenResolution?.height !== context.viewportHeight))) return;
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_CALIBRATION, 'readwrite');
      const store = tx.objectStore(STORE_CALIBRATION);
      store.put(result, 'eye_calibration_latest');
      if (context?.cameraId) {
        const key = eyeCalibrationKey(context);
        const record: EyeCalibrationRecord = { context, model:'personalized-ridge', result };
        store.put(record,key);
        store.put(record,`eye_history:${result.calibratedAt}:${key}`);
        store.put(key,'eye_calibration_latest_profile');
        if (labelled && result.passed && result.featureVersion === GAZE_FEATURE_VERSION) {
          const id = `${result.calibratedAt}:${key}`;
          const accepted = (samples: CalibrationSample[]) => {
            const distinct = new Map(samples.filter(sample => Number.isFinite(sample.timestamp) &&
              [sample.target.normalizedX, sample.target.normalizedY].every(value=>Number.isFinite(value) && value >= 0 && value <= 1) &&
              RAW_FIELDS.every(field=>Number.isFinite(sample.rawFeatureVector?.[field])))
              .map(sample=>[`${sample.target.id}:${sample.timestamp}`,sample]));
            return [...distinct.values()];
          };
          store.put({id,context,result,training:accepted(labelled.training),validation:accepted(labelled.validation),
            rejections:labelled.rejections} satisfies LabelledSession,`labelled_session:${id}`);
        }
      } else {
        store.delete('eye_calibration_latest_profile');
      }
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  }

  /**
   * Load eye calibration result
   */
  public static async loadEyeCalibration(context?: EyeCalibrationContext): Promise<CalibrationResult | null> {
    try {
      const db = await this.getDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_CALIBRATION, 'readonly');
        const store = tx.objectStore(STORE_CALIBRATION);
        const usable = (result?: CalibrationResult): result is CalibrationResult =>
          result?.passed === true && result.featureVersion === GAZE_FEATURE_VERSION &&
          (!context || (result.screenResolution?.width === context.viewportWidth &&
            result.screenResolution?.height === context.viewportHeight));
        if (context?.cameraId) {
          const key = eyeCalibrationKey(context);
          const profile = store.get(key);
          profile.onsuccess = () => {
            const active = (profile.result as EyeCalibrationRecord | undefined)?.result;
            if (usable(active)) { resolve(active); return; }
            const history = store.openCursor(IDBKeyRange.bound('eye_history:', 'eye_history;'), 'prev');
            history.onsuccess = () => {
              const cursor = history.result;
              if (cursor) {
                const record = cursor.value as EyeCalibrationRecord;
                if (eyeCalibrationKey(record.context) === key && usable(record.result)) resolve(record.result);
                else cursor.continue();
                return;
              }
              const scoped = store.get('eye_calibration_latest_profile');
              scoped.onsuccess = () => {
                if (scoped.result) { resolve(null); return; }
                const legacy = store.get('eye_calibration_latest');
                legacy.onsuccess = () => resolve(usable(legacy.result) ? legacy.result : null);
              };
            };
          };
          tx.onabort = () => reject(tx.error);
          return;
        }
        const req = store.get('eye_calibration_latest');
        req.onsuccess = () => {
          const result = req.result as CalibrationResult | undefined;
          resolve(usable(result) ? result : null);
        };
        req.onerror = () => reject(req.error);
      });
    } catch {
      return null;
    }
  }

  public static async loadEyeCalibrationHistory(): Promise<EyeCalibrationRecord[]> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_CALIBRATION, 'readonly');
      const request = tx.objectStore(STORE_CALIBRATION).getAll(IDBKeyRange.bound('eye_history:', 'eye_history;'));
      request.onsuccess = () => resolve((request.result as EyeCalibrationRecord[]).reverse());
      request.onerror = () => reject(request.error);
    });
  }

  public static async loadLabelledSessions(): Promise<LabelledSession[]> {
    const db = await this.getDB();
    return new Promise((resolve,reject)=>{
      const store = db.transaction(STORE_CALIBRATION,'readonly').objectStore(STORE_CALIBRATION);
      const request = store.getAll(IDBKeyRange.bound('labelled_session:', 'labelled_session;'));
      request.onsuccess = () => resolve(request.result as LabelledSession[]);
      request.onerror = () => reject(request.error);
    });
  }

  public static async savePersonalComparison(profileKey: string, report: unknown): Promise<void> {
    const db = await this.getDB();
    await new Promise<void>((resolve,reject)=>{
      const tx = db.transaction(STORE_CALIBRATION,'readwrite');
      tx.objectStore(STORE_CALIBRATION).put(report,`comparison:${profileKey}`);
      tx.oncomplete = ()=>resolve();
      tx.onabort = ()=>reject(tx.error);
    });
  }

  public static async loadPersonalComparison(profileKey: string): Promise<unknown> {
    const db = await this.getDB();
    return new Promise((resolve,reject)=>{
      const req = db.transaction(STORE_CALIBRATION,'readonly').objectStore(STORE_CALIBRATION).get(`comparison:${profileKey}`);
      req.onsuccess = ()=>resolve(req.result);
      req.onerror = ()=>reject(req.error);
    });
  }

  /**
   * Save head neutral calibration pose
   */
  public static async saveHeadNeutral(neutral: HeadNeutralPose): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_CALIBRATION, 'readwrite');
      const store = tx.objectStore(STORE_CALIBRATION);
      const req = store.put(neutral, 'head_neutral_latest');
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * Load head neutral calibration pose
   */
  public static async loadHeadNeutral(): Promise<HeadNeutralPose | null> {
    try {
      const db = await this.getDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_CALIBRATION, 'readonly');
        const store = tx.objectStore(STORE_CALIBRATION);
        const req = store.get('head_neutral_latest');
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return null;
    }
  }

  /**
   * Delete stored calibrations
   */
  public static async deleteCalibrations(): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_CALIBRATION, 'readwrite');
      const store = tx.objectStore(STORE_CALIBRATION);
      const req = store.clear();
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * Save user accessibility settings
   */
  public static async saveSettings(settings: UserAccessibilitySettings): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_SETTINGS, 'readwrite');
      const store = tx.objectStore(STORE_SETTINGS);
      const req = store.put(settings, 'user_settings');
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * Load user accessibility settings
   */
  public static async loadSettings(): Promise<UserAccessibilitySettings | null> {
    try {
      const db = await this.getDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_SETTINGS, 'readonly');
        const store = tx.objectStore(STORE_SETTINGS);
        const req = store.get('user_settings');
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return null;
    }
  }
}
