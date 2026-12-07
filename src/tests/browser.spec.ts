import { test, expect } from '@playwright/test';
import path from 'node:path';

test.describe('EyeControl Milestone 1 Browser Verification', () => {
  test('owns one camera scheduler and dispatches each media frame once', async ({page})=>{
    await page.goto('/',{waitUntil:'commit'});
    const result = await page.evaluate(async ()=>{
      const {CameraManager}=await import('/src/camera/CameraManager.ts');
      let hidden=false, requests=0, frames=0, stops=0;
      Object.defineProperty(document,'hidden',{configurable:true,get:()=>hidden});
      Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,
        value:async()=>({getVideoTracks:()=>[{getSettings:()=>({})}],getTracks:()=>[{stop:()=>stops++}]})});
      const callbacks=new Map<number,VideoFrameRequestCallback>();
      const video={currentTime:1,readyState:4,videoWidth:640,videoHeight:480,play:async()=>{},
        requestVideoFrameCallback:(callback:VideoFrameRequestCallback)=>{callbacks.set(++requests,callback);return requests;},
        cancelVideoFrameCallback:(id:number)=>callbacks.delete(id)} as unknown as HTMLVideoElement;
      const manager=new CameraManager({onFrame:()=>frames++});
      await manager.startCamera(video);
      const tick=(mediaTime:number)=>{
        const [id,callback]=[...callbacks.entries()][0];
        callbacks.delete(id);
        callback(performance.now(),{mediaTime} as VideoFrameCallbackMetadata);
      };
      tick(1);
      tick(1);
      hidden=true;
      document.dispatchEvent(new Event('visibilitychange'));
      const pendingWhileHidden=callbacks.size;
      await new Promise(resolve=>setTimeout(resolve,75));
      hidden=false;
      document.dispatchEvent(new Event('visibilitychange'));
      const pendingAfterReturn=callbacks.size;
      tick(2);
      manager.stopCamera();
      return {frames,pendingWhileHidden,pendingAfterReturn,pendingAfterStop:callbacks.size,stops};
    });
    expect(result).toEqual({frames:2,pendingWhileHidden:0,pendingAfterReturn:1,pendingAfterStop:0,stops:1});
  });
  test('retains only deduplicated labelled data from successful compatible calibrations', async ({page})=>{
    await page.goto('/',{waitUntil:'commit'});
    await expect(page.locator('#block-6')).toBeVisible({timeout:30000});
    const result = await page.evaluate(async ()=>{
      const {CalibrationStorage,eyeCalibrationContext}=await import('/src/storage/CalibrationStorage.ts');
      const context=eyeCalibrationContext('browser-test-camera');
      const model={calibratedAt:'2026-01-01T00:00:00.000Z',featureVersion:2,passed:false,
        screenResolution:{width:context.viewportWidth,height:context.viewportHeight}};
      const sample={timestamp:1, target:{id:'training-target',normalizedX:.5,normalizedY:.5},
        rawFeatureVector:{leftIrisX:.5,leftIrisY:.5,rightIrisX:.5,rightIrisY:.5,leftOpenness:.3,rightOpenness:.3,
          headYaw:0,headPitch:0,headRoll:0,faceCenterX:.5,faceCenterY:.5,faceScale:.3,timestamp:1}};
      const data={training:[sample,sample,{...sample,timestamp:3,rawFeatureVector:{leftIrisX:.5}}],validation:[{...sample,timestamp:2}],rejections:{blink:2}};
      await CalibrationStorage.saveEyeCalibration(model,context,data);
      const failed=(await CalibrationStorage.loadLabelledSessions()).length;
      await CalibrationStorage.saveEyeCalibration({...model,passed:true},context,data);
      await CalibrationStorage.saveEyeCalibration({...model,calibratedAt:'2026-01-02T00:00:00.000Z'},context,data);
      const afterFailure=(await CalibrationStorage.loadEyeCalibration(context))?.calibratedAt;
      const db=await new Promise((resolve,reject)=>{
        const req=indexedDB.open('EyeControlDB');
        req.onsuccess=()=>resolve(req.result);
        req.onerror=()=>reject(req.error);
      });
      const {eyeCalibrationKey}=await import('/src/storage/CalibrationStorage.ts');
      await new Promise<void>((resolve,reject)=>{
        const tx=db.transaction('calibration','readwrite');
        tx.objectStore('calibration').put({context,result:model},eyeCalibrationKey(context));
        tx.oncomplete=()=>resolve();
        tx.onabort=()=>reject(tx.error);
      });
      db.close();
      const fallback=(await CalibrationStorage.loadEyeCalibration(context))?.calibratedAt;
      const sessions=await CalibrationStorage.loadLabelledSessions();
      await CalibrationStorage.deleteCalibrations();
      return {failed,afterFailure,fallback,training:sessions[0].training.length, validation:sessions[0].validation.length,
        afterDeletion:(await CalibrationStorage.loadLabelledSessions()).length};
    });
    expect(result).toEqual({failed:0,afterFailure:'2026-01-01T00:00:00.000Z',fallback:'2026-01-01T00:00:00.000Z',
      training:1,validation:1,afterDeletion:0});
  });
  test('keeps every dashboard tile readable through actual gaze dwell feedback', async ({page})=>{
    await page.goto('/',{waitUntil:'commit'});
    await expect(page.locator('#block-6')).toBeVisible({timeout:30000});
    const checks = await page.evaluate(async ()=>{
      const loaded = performance.getEntriesByType('resource').find(entry=>
        new URL(entry.name).pathname.endsWith('/src/interaction/SelectionManager.ts'));
      const {SelectionManager}=await import(loaded?.name ?? '/src/interaction/SelectionManager.ts');
      const selection=SelectionManager.getInstance();
      selection.setRestMode(false);
      selection.setSelectionMethod('dwell');
      const ready={confidence:.95,isReliable:true,isBlinking:false,isOutOfBounds:false,isFaceLost:false,isPoseExtreme:false};
      const colors = (tile: HTMLElement)=>[getComputedStyle(tile).backgroundColor,
        getComputedStyle(tile.querySelector('h1')!).color,getComputedStyle(tile.querySelector('svg')!).color];
      const result=[];
      for(let i=1;i<=6;i++){
        const tile=document.getElementById(`block-${i}`)!;
        const rect=tile.getBoundingClientRect();
        const point={x:rect.left+rect.width/2,y:rect.top+rect.height/2};
        selection.cancel();
        const normal=colors(tile);
        const start=performance.now()+i*2000;
        selection.update(point,ready,start);
        selection.update(point,ready,start+500);
        selection.update(point,ready,start+700);
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        result.push({id:tile.id,normal, active:colors(tile), lock:tile.dataset.gazeLock, dwell:tile.dataset.dwellState});
      }
      selection.cancel();
      return result;
    });
    for(const check of checks){
      expect(check.active).toEqual(check.normal);
      expect(check.active[0]).not.toBe('rgb(255, 255, 255)');
      expect(check.lock,check.id).toBe('target');
      expect(check.dwell,check.id).toBe('dwelling');
    }
  });
  test('renders 6-block home dashboard with synchronized dwell text, SOS button, and zero console errors', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await expect(page).toHaveTitle(/EyeControl/);

    // 6-Block Home Dashboard & synchronized default 1.0 s dwell hint
    await expect(page.locator('#block-1')).toContainText('Speak');
    await expect(page.locator('#block-2')).toContainText('News');
    await expect(page.locator('#block-3')).toContainText('YouTube');
    await expect(page.locator('#block-4')).toContainText('Help');
    await expect(page.locator('#block-5')).toContainText('Settings');
    await expect(page.locator('#block-6')).toContainText('Calibrate');
    await expect(page.locator('text=hold 1.0 s')).toBeVisible();

    // SOS button is accessible directly on Home even when tracking is unavailable
    await expect(page.locator('#home-btn-sos')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('opens Settings drawer, synchronizes dwell duration to 1.5s, and closes cleanly', async ({ page }) => {
    await page.goto('/');

    // Open Settings via block-5
    await page.click('#block-5');
    await expect(page.locator('#settings-drawer-title')).toBeVisible();
    await expect(page.locator('#setting-btn-recalibrate')).toBeVisible();

    // Update dwell duration to 1.5s and verify Home text updates symmetrically
    await page.click('#setting-dwell-1500');
    await page.click('#btn-close-settings');
    await expect(page.locator('#settings-drawer-title')).not.toBeVisible();
    await expect(page.locator('text=hold 1.5 s')).toBeVisible();
  });

  test('opens the independent camera positioning assistant from Settings', async ({ page }) => {
    await page.goto('/');
    await page.click('#block-5');
    await expect(page.locator('#setting-btn-camera-alignment')).toBeVisible();
    await page.click('#setting-btn-camera-alignment');
    await expect(page.getByRole('dialog', { name: 'Camera positioning check' })).toBeVisible();
    await expect(page.getByText(/Eye level cannot be determined reliably/i)).toBeVisible();
    await expect(page.getByRole('link', { name:'Open isolated five-target vertical iris diagnostic' })).toHaveAttribute('href', '/?gazeLab&raw&vertical=1');
    await page.getByRole('button', { name: 'Close camera positioning check' }).click();
    await expect(page.getByRole('dialog', { name: 'Camera positioning check' })).not.toBeVisible();
  });

  test('navigates to Speak AAC board and Help & Emergency without tracking', async ({ page }) => {
    await page.goto('/');

    // Speak AAC board works offline with click/keyboard
    await page.click('#block-1');
    await expect(page.locator('#speak-btn-speak')).toBeVisible();
    await page.click('#phrase-btn-basic-0');
    await expect(page.getByRole('region', { name: 'Sentence Builder' }).getByText('Yes')).toBeVisible();

    // Header SOS button is visible on child pages even when camera/tracking is unavailable
    await expect(page.locator('#btn-header-sos')).toBeVisible();
    await page.click('#nav-back-home');
    await expect(page.locator('#block-1')).toBeVisible();
  });

  test('SOS confirmation, truthful unconfirmed delivery status, and cancellation work cleanly', async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#home-btn-sos')).toBeVisible();

    // Open SOS via global F9 shortcut (works even when tracking unavailable)
    await page.keyboard.press('F9');
    await expect(page.locator('text=EMERGENCY SOS')).toBeVisible();

    // Stub window.open to avoid external dialer prompt while verifying truthful status
    await page.evaluate(() => {
      window.open = () => ({} as Window);
    });

    await page.click('#sos-btn-confirm');
    const statusBanner = page.locator('[data-testid="sos-delivery-status"]');
    await expect(statusBanner).toBeVisible();
    await expect(statusBanner).toContainText('delivery unconfirmed');

    // Cancel / Stop Alarm closes cleanly
    await page.click('#sos-btn-cancel');
    await expect(page.locator('text=EMERGENCY SOS')).not.toBeVisible();
  });

  test('launches YouTube in a single external window without duplicate window.open calls', async ({ page }) => {
    await page.goto('/');

    const openedUrls: string[] = [];
    await page.exposeFunction('recordWindowOpen', (url: string) => {
      openedUrls.push(url);
    });
    await page.addInitScript(() => {
      window.open = ((url?: string | URL) => {
        (window as unknown as { recordWindowOpen: (u: string) => void }).recordWindowOpen(String(url ?? ''));
        return null;
      }) as typeof window.open;
    });

    await page.reload();
    await page.click('#block-3');
    expect(openedUrls).toEqual(['https://www.youtube.com']);
  });

  test('verifies coordinate mapping across viewports, scroll offsets, calibration 17-point toggle, and diagnostic mode', async ({ page }) => {
    // 1. Test at 1280x720 viewport
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');

    const metricsSmall = await page.evaluate(() => ({
      innerW: window.innerWidth,
      innerH: window.innerHeight,
      dpr: window.devicePixelRatio,
      screenX: window.screenX,
      screenY: window.screenY,
      block1Rect: document.querySelector('#block-1')?.getBoundingClientRect().toJSON(),
    }));
    expect(metricsSmall.innerW).toBe(1280);
    expect(metricsSmall.innerH).toBe(720);
    expect(metricsSmall.block1Rect.width).toBeGreaterThan(200);

    // 2. Resize to 1600x900 and verify responsive layout updates
    await page.setViewportSize({ width: 1600, height: 900 });
    const metricsLarge = await page.evaluate(() => ({
      innerW: window.innerWidth,
      innerH: window.innerHeight,
      block1Rect: document.querySelector('#block-1')?.getBoundingClientRect().toJSON(),
    }));
    expect(metricsLarge.innerW).toBe(1600);
    expect(metricsLarge.block1Rect.width).toBeGreaterThan(metricsSmall.block1Rect.width);

    // 3. Navigate to Calibration, toggle 17-point selector, and inspect Diagnostic Mode
    await page.click('#block-6');
    await expect(page.locator('#btn-select-17point')).toBeVisible();
    await page.click('#btn-select-17point');
    await expect(page.locator('text=Sequential 17-Point Calibration + 4 Validation Targets')).toBeVisible();

    await page.click('#btn-toggle-diagnostics');
    const diagBody = page.locator('#diagnostic-panel-body');
    await expect(diagBody).toBeVisible();
    await expect(diagBody).toContainText('Camera Status:');
    await expect(diagBody).toContainText('Face Detection:');
    await expect(diagBody).toContainText('Eye Tracking Status:');
    await expect(diagBody).toContainText('Calibration Status:');
    await expect(diagBody).toContainText('Tracking Confidence:');
    await expect(diagBody).toContainText('Gaze Raw (X, Y):');
    await expect(diagBody).toContainText('Cursor Pos (X, Y):');
    await expect(diagBody).toContainText('FPS:');
    await expect(diagBody).toContainText('Selection State:');

    // 4. Test scroll position effect on getBoundingClientRect() in Speak/News page
    await page.click('#nav-back-home');
    await page.click('#block-1');
    const phraseBtn = page.locator('#phrase-btn-basic-0');
    const beforeRect = await phraseBtn.evaluate((el) => el.getBoundingClientRect().top);
    await page.evaluate(() => window.scrollBy(0, 120));
    const afterRect = await phraseBtn.evaluate((el) => el.getBoundingClientRect().top);
    expect(beforeRect).toBeGreaterThan(0);
    expect(afterRect).toBeGreaterThan(0);
  });

  test('opens the passive raw gaze lab with the trained Fold 3 model and no selection controls', async ({ page }) => {
    await page.goto('/?gazeLab=1&raw=1');
    await expect(page.getByRole('heading', { name:'Raw gaze verification' })).toBeVisible({timeout:30000});
    await expect(page.getByLabel('Filter')).toHaveValue('raw');
    await expect(page.getByText('Start nine-point check')).toBeVisible();
    await expect(page.getByLabel('Trial')).toHaveCount(0);
    await expect(page.getByText(/no selection, click, scroll, blink, backend, or extension actions/i)).toBeVisible();
    const fold = await page.evaluate(async () => (await (await fetch('/__eye_research/model.json')).json()).fold);
    expect(fold).toBe(3);
    await page.getByLabel('Model').selectOption('neural');
    await page.getByRole('button', {name:'Check browser / Python parity'}).click();
    await expect(page.locator('output')).toContainText('full input + runtime');
    const parity = await page.locator('output').textContent();
    const deltas = parity?.match(/image tensor ([\d.e-]+) · features ([\d.e-]+) · runtime only ([\d.e-]+) · full input \+ runtime ([\d.e-]+)/);
    expect(deltas, parity ?? 'Parity output missing').not.toBeNull();
    expect(Number(deltas![1])).toBeLessThanOrEqual(0.0176);
    expect(Number(deltas![2])).toBeLessThanOrEqual(0.000001);
    expect(Number(deltas![3])).toBeLessThanOrEqual(0.00001);
    expect(Number(deltas![4])).toBeLessThanOrEqual(0.001);
    await page.goto('/?gazeLab=1&raw=1&vertical=1');
    await expect(page.getByRole('heading', { name:'Raw gaze verification' })).toBeVisible({timeout:30000});
    await expect(page.getByLabel('Vertical eye test')).toBeChecked();
    await expect(page.getByRole('region', { name:'Live vertical iris movement graph' })).toBeVisible();
    await expect(page.getByText('Run full vertical evaluation')).toBeVisible();
  });

  test('unified round gaze cursor follows mouse, hides the native cursor, and remains reversible', async ({page})=>{
    await page.goto('/');
    await page.locator('#block-5').click();
    const toggle = page.getByRole('checkbox',{name:'Hybrid Mouse + Gaze Mode'});
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await expect(page.locator('.hybrid-mouse-gaze-active')).toHaveCount(1);
    await page.mouse.move(240,180);
    const cursor = page.getByTestId('unified-input-cursor');
    await expect(cursor).toBeVisible();
    await expect(cursor).toHaveAttribute('data-input-source','mouse');
    await expect(cursor.locator('div').first()).toHaveCSS('border-radius','50%');
    const nativeCursor = await page.locator('#root button').first().evaluate(el=>getComputedStyle(el).cursor);
    expect(nativeCursor).toBe('none');
    await toggle.uncheck();
    await expect(page.locator('.hybrid-mouse-gaze-active')).toHaveCount(0);
    await expect(cursor).toHaveCount(0);
  });

  test('mouse hover fills the existing blue dwell progress in Hybrid Mouse + Gaze Mode', async ({page})=>{
    await page.goto('/');
    await page.locator('#block-5').click();
    await page.getByRole('checkbox',{name:'Hybrid Mouse + Gaze Mode'}).check();
    const dwellTarget = page.locator('#setting-dwell-1500');
    await dwellTarget.scrollIntoViewIfNeeded();
    const bounds = await dwellTarget.boundingBox();
    expect(bounds).not.toBeNull();
    await page.mouse.move(bounds!.x+bounds!.width/2,bounds!.y+bounds!.height/2);
    await expect(dwellTarget).toHaveAttribute('data-dwell-state','dwelling');
    await expect(page.getByTestId('eye-cursor-progress-ring')).toBeVisible();
    const progressWidth = await dwellTarget.evaluate(el=>{
      const fill=[...el.querySelectorAll('span')].find(span=>(span as HTMLElement).style.backgroundColor==='rgb(0, 136, 255)');
      return fill ? (fill as HTMLElement).getBoundingClientRect().width : 0;
    });
    expect(progressWidth).toBeGreaterThan(0);
  });

  test('extension content script uses the same hybrid mouse and gaze handoff', async ({page})=>{
    await page.addInitScript(()=>{
      const chromeApi:any = (window as any).chrome ?? {};
      chromeApi.runtime = {
        onMessage:{addListener:(listener:(message:any)=>void)=>{(window as any).__eyeControlExtensionMessage=listener;}},
        sendMessage:async (message:any)=>message?.type==='GET_STATUS' ? {settings:{hybridMouseGaze:true}} : {success:true},
        getManifest:()=>({content_scripts:[]}),
      };
      Object.defineProperty(window,'chrome',{configurable:true,value:chromeApi});
    });
    await page.goto('/');
    await page.addScriptTag({path:path.resolve(process.cwd(),'extension/gaze_safety.js')});
    await page.addScriptTag({path:path.resolve(process.cwd(),'extension/content.js')});
    await page.addStyleTag({path:path.resolve(process.cwd(),'extension/content.css')});
    await expect(page.locator('#eyecontrol-hybrid-mode')).toHaveCount(0);
    await page.mouse.move(230,170);
    await expect(page.locator('.eyecontrol-cursor')).toHaveAttribute('data-input-source','mouse');
    await expect(page.locator('html')).toHaveClass(/eyecontrol-hybrid-active/);
    expect(await page.locator('body').evaluate(el=>getComputedStyle(el).cursor)).toBe('none');
    await expect(page.locator('.eyecontrol-cursor-inner-dot')).toBeVisible();
    await expect(page.locator('.eyecontrol-cursor-arrow')).toHaveCount(0);
    const transform = await page.locator('.eyecontrol-cursor').evaluate(el=>(el as HTMLElement).style.transform);
    expect(transform).toContain('230px, 170px');

    await page.waitForTimeout(2050);
    const sendGaze = () => page.evaluate(()=>{
      const listener=(window as any).__eyeControlExtensionMessage;
      listener?.({type:'GAZE_POINT_UPDATE',ownership:'hybrid-test',payload:{
        x:500,y:350,viewportWidth:window.innerWidth,viewportHeight:window.innerHeight,
        confidence:.95,timestamp:Date.now(),deliberateClosure:false,
      }});
    });
    await sendGaze();
    await expect(page.locator('.eyecontrol-cursor')).toHaveAttribute('data-input-source','returning');
    await page.waitForTimeout(360);
    await sendGaze();
    await expect(page.locator('.eyecontrol-cursor')).toHaveAttribute('data-input-source','gaze');
  });
});
