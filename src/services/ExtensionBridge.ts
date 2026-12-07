/**
 * ExtensionBridge
 * Automatically bridges gaze tracking coordinates from the EyeControl Web Application
 * to the EyeControl Chrome Extension (Manifest V3) running on YouTube and India Today.
 */

export class ExtensionBridge {
  private static instance: ExtensionBridge | null = null;
  private extensionId: string | null = null;
  private isConnected: boolean = false;
  private lastStreamTime: number = 0;
  private allowedLocally: boolean | null = null;
  private readonly ownershipListeners = new Set<()=>void>();
  private readonly controlSession = globalThis.crypto?.randomUUID?.() ?? String(Date.now());
  private broadcastChannel: BroadcastChannel | null = null;

  public static getInstance(): ExtensionBridge {
    if (!ExtensionBridge.instance) {
      ExtensionBridge.instance = new ExtensionBridge();
    }
    return ExtensionBridge.instance;
  }

  private constructor() {
    this.detectExtension();
    this.initAutoBridge();
  }

  private initAutoBridge(): void {
    try {
      if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
        this.broadcastChannel = new BroadcastChannel('eyecontrol_gaze_channel');
      }
    } catch {
      // BroadcastChannel unsupported or restricted
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('message', (event) => {
        if (event.source !== window || event.origin !== location.origin) return;
        if (event.data?.type === 'EYECONTROL_LOCAL_OWNERSHIP') {
          this.allowedLocally = event.data.allowed === true;
          this.ownershipListeners.forEach(listener=>listener());
        }
        if (event.data && event.data.type === 'EYECONTROL_EXTENSION_INSTALLED') {
          this.isConnected = true;
          console.log('[ExtensionBridge] Auto-bridge extension detected and connected!');
        }
      });
      window.postMessage({type:'EYECONTROL_REQUEST_LOCAL_OWNERSHIP'},location.origin);
    }
  }

  public allowsLocalGaze(): boolean {
    return this.allowedLocally !== false;
  }

  public onOwnershipChange(listener: ()=>void) {
    this.ownershipListeners.add(listener);
    return ()=>this.ownershipListeners.delete(listener);
  }

  public detectExtension(): void {
    if (typeof localStorage === 'undefined') return;
    const savedId = localStorage.getItem('eyecontrol_extension_id');
    if (savedId) {
      this.extensionId = savedId;
      this.pingExtension(savedId);
    }
  }

  public setExtensionId(id: string): void {
    this.extensionId = id;
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('eyecontrol_extension_id', id);
    }
    this.pingExtension(id);
  }

  public getExtensionId(): string | null {
    return this.extensionId;
  }

  public getIsConnected(): boolean {
    return this.isConnected;
  }

  public pingExtension(id: string): void {
    if (typeof window === 'undefined') return;
    const chromeApi = (window as any).chrome;
    if (chromeApi && chromeApi.runtime && chromeApi.runtime.sendMessage) {
      try {
        chromeApi.runtime.sendMessage(
          id,
          { type: 'EYECONTROL_PING' },
          (response: any) => {
            if (response && response.status === 'connected') {
              this.isConnected = true;
              console.log('[ExtensionBridge] Successfully connected to EyeControl Extension:', id);
            } else {
              this.isConnected = false;
            }
          }
        );
      } catch {
        this.isConnected = false;
      }
    }
  }

  /**
   * Stream gaze coordinates to Chrome Extension at ~30 FPS
   * Broadcasts via postMessage and BroadcastChannel for automatic zero-config bridging,
   * as well as direct chrome.runtime.sendMessage if extensionId is configured.
   */
  public suspendGaze(): void {
    this.lastStreamTime = -Infinity;
    this.sendGazePoint(0, 0, 0);
  }

  public sendGazePoint(x: number, y: number, confidence: number, deliberateClosure = false): void {
    const now = performance.now();
    if (now - this.lastStreamTime < 30) return; // ~33 FPS throttle
    this.lastStreamTime = now;

    const payload = {
      x,
      y,
      confidence: Number.isFinite(confidence) ? confidence : 0,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      timestamp: Date.now(),
      controlSession: this.controlSession,
      deliberateClosure,
    };

    // 1. PostMessage auto-bridge (bridge_injector.js receives this on localhost)
    if (typeof window !== 'undefined') {
      window.postMessage({ type: 'EYECONTROL_GAZE_STREAM', payload }, window.location.origin);
    }

    // 3. Direct chrome.runtime.sendMessage if extension ID is configured
    if (this.extensionId) {
      const chromeApi = (window as any).chrome;
      if (chromeApi && chromeApi.runtime && chromeApi.runtime.sendMessage) {
        try {
          chromeApi.runtime.sendMessage(
            this.extensionId,
            {
              type: 'EYECONTROL_GAZE_UPDATE',
              payload,
            },
            () => {}
          );
        } catch {
          // Extension may have reloaded
        }
      }
    }
  }

  /**
   * Synchronize dwell duration and interaction settings with the Chrome Extension
   */
  public syncSettings(settings: { dwellTimeMs?: number; soundFeedback?: boolean; hybridMouseGaze?: boolean }): void {
    if (typeof window !== 'undefined') {
      window.postMessage({ type: 'EYECONTROL_SETTINGS_SYNC', payload: settings }, window.location.origin);
    }

    if (this.broadcastChannel) {
      try {
        this.broadcastChannel.postMessage({ type: 'EYECONTROL_SETTINGS_SYNC', payload: settings });
      } catch {
        // Ignore closed channel
      }
    }

    if (this.extensionId) {
      const chromeApi = (window as any).chrome;
      if (chromeApi && chromeApi.runtime && chromeApi.runtime.sendMessage) {
        try {
          chromeApi.runtime.sendMessage(
            this.extensionId,
            {
              type: 'EYECONTROL_SETTINGS_SYNC',
              payload: settings,
            },
            () => {}
          );
        } catch {
          // Extension may have reloaded
        }
      }
    }
  }
}
