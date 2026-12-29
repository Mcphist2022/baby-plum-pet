/**
 * 糖梅宝宝桌宠 · 原版 .anm2 帧驱动状态机与完整互动（M3 三大招式 + M3.1 定向滑移 + M4 饶恕/番茄钟/击破彩蛋）
 *
 * 单一职责：
 *   - 维护宠物状态（idle / dragging / slam / spin / bounce / spared / hidden）与合法迁移，发布冻结事件 pet:state_change。
 *   - 按 30 FPS 驱动原版 .anm2 动画时间轴与精确 Trigger（Attack2@19、Attack1@7、Attack3@22、Death@10/@51、Descend@23、Leave@24）。
 *   - 招式与扩展互动：
 *       · 大坐（SLAM → Attack2）、螺旋旋转（SPIN → Attack1 按点击部位归一化滑移）、台球反弹（BOUNCE → Attack3*）；
 *       · 和平饶恕（spared）：Leave(58 帧，24 帧起飞加速离顶) → 溜溜笛隐藏态 → flute:summon 播 Descend(37 帧) 降落回 idle；
 *       · 番茄钟提醒（pomodoro:finish）：短时台球反弹(~3s) + 自动衔接大坐；若在收起态/隐藏态先召回/复活落地后补放；
 *       · 5 秒 20 连击彩蛋（hidden）：Death(52 帧：@10 炸密集红泪+血泊，@51 播 defeat 音效+像素烟雾隐藏) → 隐藏 3 秒 → Descend(37 帧) 复活回 idle；
 *       · 优雅退出（app:quit_request）：可见态播 Leave 挥手后回调 onQuitReady。
 *   - 窗口失焦绝不中断自主招式与演出；仅托盘重置（interrupt）、飞行中左键刹停（brakeBounce）、主动拖拽允许中止普通招式。
 *
 * 禁止：
 *   - 不直接操作 Canvas / DOM，不直接 require bullet_pool.js / renderer.js / sprite_loader.js / input_router.js。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.PetStateMachine = api.PetStateMachine;
    root.BabyPlum.DEFAULT_SKILLS_CONFIG = api.DEFAULT_SKILLS_CONFIG;
    root.BabyPlum.DEFAULT_IDLE_ACTIONS_CONFIG = api.DEFAULT_IDLE_ACTIONS_CONFIG;
    root.BabyPlum.normalizeSkillsConfig = api.normalizeSkillsConfig;
    root.BabyPlum.normalizeIdleActionsConfig = api.normalizeIdleActionsConfig;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MAX_STEP_DT_MS = 50;
  const FEEDBACK_DURATION_MS = 280;
  const DEFAULT_FPS = 30;
  const BOUNCE_SFX_INTERVAL_MS = 180;

  const IDLE_ACTION_POOL_IDS = Object.freeze([
    'happy_giggle',
    'squint_smile',
    'sleepy_chill',
    'shy_pout',
    'peek_look',
    'happy_tilt',
  ]);
  const MICRO_EXPRESSION_IDS = Object.freeze([
    ...IDLE_ACTION_POOL_IDS,
    'hurt_cry',
  ]);
  const MICRO_WAIT_MIN_MS = 270000;
  const MICRO_WAIT_MAX_MS = 330000;
  const MICRO_DURATION_MIN_MS = 900;
  const MICRO_DURATION_MAX_MS = 1700;

  const DEFAULT_IDLE_ACTIONS_CONFIG = Object.freeze({
    pool: IDLE_ACTION_POOL_IDS,
    wait_min_ms: MICRO_WAIT_MIN_MS,
    wait_max_ms: MICRO_WAIT_MAX_MS,
    duration_min_ms: MICRO_DURATION_MIN_MS,
    duration_max_ms: MICRO_DURATION_MAX_MS,
    feed_happy_duration_ms: 1350,
    feed_happy_sfx: 'flute',
  });

  // 喂食开心演出配置：从桌面静置/待机自带动作池中随机抽取动作展示，保留糖梅溜溜笛音效且无额外掉币/产泪副作用
  const HAPPY_ANIM_CONFIG = Object.freeze({
    animName: 'Idle',
    pool: IDLE_ACTION_POOL_IDS,
    durationMs: DEFAULT_IDLE_ACTIONS_CONFIG.feed_happy_duration_ms,
    sfxName: DEFAULT_IDLE_ACTIONS_CONFIG.feed_happy_sfx,
  });

  // .anm2 未注入时的权威原版帧数回退表（强制规避 Attack3 Root Delay=40 瑕疵，严格 30 帧）
  const FALLBACK_ANIM_TICKS = Object.freeze({
    Idle: 16,
    Attack1: 34,
    Attack2: 40,
    Attack3: 30,
    Attack3Loop: 8,
    Attack3BackLoop: 8,
    Attack3End: 18,
    Death: 52,
    Descend: 37,
    Leave: 58,
  });

  const GESTURE_FEEDBACK_STYLE = Object.freeze({
    'pet:single_click': { label: 'SINGLE', color: '#f43f5e' },
    'pet:triple_click': { label: 'TRIPLE', color: '#a855f7' },
    'pet:long_press': { label: 'LONG', color: '#f59e0b' },
    'pet:flick': { label: 'FLICK', color: '#38bdf8' },
  });

  const DEFAULT_SKILLS_CONFIG = Object.freeze({
    slam: Object.freeze({
      anm2_name: 'Attack2',
      shoot_frame: 19,
      bullet_radius_px: 12.5,
      tear_anim: 'RegularTear7',
      rings: Object.freeze([
        Object.freeze({
          name: 'inner',
          count: 14,
          speed_px_s: 145,
          spawn_radius_px: 90,
          launch_z_px: 24,
          vz_px_s: 40,
          gravity_px_s2: 220,
          color: '#df1f38',
        }),
        Object.freeze({
          name: 'outer',
          count: 8,
          speed_px_s: 285,
          spawn_radius_px: 130,
          launch_z_px: 28,
          vz_px_s: 82,
          gravity_px_s2: 165,
          color: '#df1f38',
        }),
      ]),
      water_stain: true,
    }),
    spin: Object.freeze({
      anm2_name: 'Attack1',
      shoot_frame: 7,
      duration_ms: 1500,
      emit_duration_ms: 450,
      bullet_count: 13,
      emit_interval_ms: 36,
      angle_step_deg: 27.7,
      bullet_speed_px_s: 235,
      bullet_radius_px: 12.5,
      tear_anim: 'RegularTear7',
      glide_distance_px: 140,
      center_deadzone_px: 6,
      glide_start_frame: 4,
      glide_end_frame: 26,
      wall_min_space_ratio: 0.25,
      launch_z_px: 36,
      vz_px_s: 55,
      gravity_px_s2: 130,
      color: '#df1f38',
    }),
    bounce: Object.freeze({
      anm2_windup: 'Attack3',
      anm2_loop_front: 'Attack3Loop',
      anm2_loop_back: 'Attack3BackLoop',
      anm2_end: 'Attack3End',
      shoot_frame: 22,
      flick_start_frame: 18,
      duration_ms: 5000,
      bullet_speed_px_s: 320,
      pet_speed_px_s: 480,
      min_pet_speed_px_s: 320,
      max_pet_speed_px_s: 960,
      spray_count: 6,
      spray_speed_px_s: 230,
      spray_cone_deg: 20,
      spray_interval_ms: 52,
      spray_radius_scales: Object.freeze([0.68, 1.0, 1.35]),
      spray_tear_anims: Object.freeze(['RegularTear3', 'RegularTear7', 'RegularTear9']),
      spray_speed_jitter_ratio: 0.22,
      spray_z_range_px: Object.freeze([26, 46]),
      spray_vz_range_px_s: Object.freeze([18, 78]),
      spray_gravity_px_s2: 210,
      wall_bounce: true,
      stop_on_single_click: true,
      color: '#df1f38',
    }),
  });

  const DEFAULT_EGG_CONFIG = Object.freeze({
    burst_bullet_count: 18,
    burst_speed_px_s: 250,
    burst_radius_px: 12.5,
    burst_tear_anim: 'RegularTear7',
    smoke_duration_ms: 650,
    smoke_particle_count: 14,
    revive_delay_ms: 3000,
  });

  const DEFAULT_POMODORO_ALERT_CONFIG = Object.freeze({
    alert_bounce_ms: 3000,
    alert_follow_slam: true,
  });

  const DEFAULT_FLUTE_MOTION_CONFIG = Object.freeze({
    leave_lift_accel_px_s2: 1400,
  });

  function positiveNumber(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
  }

  function nonNegativeNumber(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
  }

  function positiveInt(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
  }

  function nonEmptyString(value, fallback) {
    return typeof value === 'string' && value.length > 0 ? value : fallback;
  }

  function normalizeRange(raw, fallback) {
    if (
      Array.isArray(raw) &&
      raw.length >= 2 &&
      typeof raw[0] === 'number' &&
      Number.isFinite(raw[0]) &&
      typeof raw[1] === 'number' &&
      Number.isFinite(raw[1])
    ) {
      return Object.freeze([Math.min(raw[0], raw[1]), Math.max(raw[0], raw[1])]);
    }
    return fallback;
  }

  function normalizeNumberList(raw, fallback) {
    if (Array.isArray(raw) && raw.length > 0) {
      const valid = raw.filter((v) => typeof v === 'number' && Number.isFinite(v) && v > 0);
      if (valid.length > 0) return Object.freeze(valid);
    }
    return fallback;
  }

  function normalizeStringList(raw, fallback) {
    if (Array.isArray(raw) && raw.length > 0) {
      const valid = raw.filter((v) => typeof v === 'string' && v.length > 0);
      if (valid.length > 0) return Object.freeze(valid);
    }
    return fallback;
  }

  function normalizeSkillsConfig(rawSkills) {
    const src = rawSkills && typeof rawSkills === 'object' ? rawSkills : {};
    const rawSlam = src.slam && typeof src.slam === 'object' ? src.slam : {};
    const rawSpin = src.spin && typeof src.spin === 'object' ? src.spin : {};
    const rawBounce = src.bounce && typeof src.bounce === 'object' ? src.bounce : {};

    let rings = DEFAULT_SKILLS_CONFIG.slam.rings;
    if (Array.isArray(rawSlam.rings) && rawSlam.rings.length > 0) {
      const list = [];
      for (let i = 0; i < rawSlam.rings.length; i += 1) {
        const r = rawSlam.rings[i];
        if (!r || typeof r !== 'object') continue;
        const fb = DEFAULT_SKILLS_CONFIG.slam.rings[Math.min(i, DEFAULT_SKILLS_CONFIG.slam.rings.length - 1)];
        list.push(
          Object.freeze({
            name: nonEmptyString(r.name, fb.name),
            count: positiveInt(r.count, fb.count),
            speed_px_s: positiveNumber(r.speed_px_s, fb.speed_px_s),
            spawn_radius_px: positiveNumber(r.spawn_radius_px, fb.spawn_radius_px),
            launch_z_px: nonNegativeNumber(r.launch_z_px, fb.launch_z_px),
            vz_px_s: typeof r.vz_px_s === 'number' && Number.isFinite(r.vz_px_s) ? r.vz_px_s : fb.vz_px_s,
            gravity_px_s2: nonNegativeNumber(r.gravity_px_s2, fb.gravity_px_s2),
            color: nonEmptyString(r.color, fb.color),
          })
        );
      }
      if (list.length > 0) rings = Object.freeze(list);
    }

    const baseBounceSpeed = positiveNumber(
      rawBounce.bullet_speed_px_s,
      DEFAULT_SKILLS_CONFIG.bounce.bullet_speed_px_s
    );
    const minPetSpeed = positiveNumber(rawBounce.min_pet_speed_px_s, baseBounceSpeed);
    const maxPetSpeed = Math.max(
      minPetSpeed,
      positiveNumber(rawBounce.max_pet_speed_px_s, baseBounceSpeed * 3)
    );
    const defaultPetSpeed = Math.min(
      maxPetSpeed,
      Math.max(minPetSpeed, positiveNumber(rawBounce.pet_speed_px_s, Math.round(baseBounceSpeed * 1.5)))
    );

    const spinGlideStart = nonNegativeNumber(
      rawSpin.glide_start_frame,
      DEFAULT_SKILLS_CONFIG.spin.glide_start_frame
    );

    return Object.freeze({
      slam: Object.freeze({
        anm2_name: nonEmptyString(rawSlam.anm2_name, DEFAULT_SKILLS_CONFIG.slam.anm2_name),
        shoot_frame: nonNegativeNumber(rawSlam.shoot_frame, DEFAULT_SKILLS_CONFIG.slam.shoot_frame),
        bullet_radius_px: positiveNumber(rawSlam.bullet_radius_px, DEFAULT_SKILLS_CONFIG.slam.bullet_radius_px),
        tear_anim: nonEmptyString(rawSlam.tear_anim, DEFAULT_SKILLS_CONFIG.slam.tear_anim),
        rings,
        water_stain:
          typeof rawSlam.water_stain === 'boolean'
            ? rawSlam.water_stain
            : DEFAULT_SKILLS_CONFIG.slam.water_stain,
      }),
      spin: Object.freeze({
        anm2_name: nonEmptyString(rawSpin.anm2_name, DEFAULT_SKILLS_CONFIG.spin.anm2_name),
        shoot_frame: nonNegativeNumber(rawSpin.shoot_frame, DEFAULT_SKILLS_CONFIG.spin.shoot_frame),
        duration_ms: positiveNumber(rawSpin.duration_ms, DEFAULT_SKILLS_CONFIG.spin.duration_ms),
        emit_duration_ms: positiveNumber(rawSpin.emit_duration_ms, DEFAULT_SKILLS_CONFIG.spin.emit_duration_ms),
        bullet_count: positiveInt(rawSpin.bullet_count, DEFAULT_SKILLS_CONFIG.spin.bullet_count),
        emit_interval_ms: positiveNumber(rawSpin.emit_interval_ms, DEFAULT_SKILLS_CONFIG.spin.emit_interval_ms),
        angle_step_deg: positiveNumber(rawSpin.angle_step_deg, DEFAULT_SKILLS_CONFIG.spin.angle_step_deg),
        bullet_speed_px_s: positiveNumber(
          rawSpin.bullet_speed_px_s,
          DEFAULT_SKILLS_CONFIG.spin.bullet_speed_px_s
        ),
        bullet_radius_px: positiveNumber(rawSpin.bullet_radius_px, DEFAULT_SKILLS_CONFIG.spin.bullet_radius_px),
        tear_anim: nonEmptyString(rawSpin.tear_anim, DEFAULT_SKILLS_CONFIG.spin.tear_anim),
        glide_distance_px: nonNegativeNumber(
          rawSpin.glide_distance_px,
          DEFAULT_SKILLS_CONFIG.spin.glide_distance_px
        ),
        center_deadzone_px: positiveNumber(
          rawSpin.center_deadzone_px,
          DEFAULT_SKILLS_CONFIG.spin.center_deadzone_px
        ),
        glide_start_frame: spinGlideStart,
        glide_end_frame: Math.max(
          spinGlideStart + 1,
          positiveNumber(rawSpin.glide_end_frame, DEFAULT_SKILLS_CONFIG.spin.glide_end_frame)
        ),
        wall_min_space_ratio:
          typeof rawSpin.wall_min_space_ratio === 'number' &&
          Number.isFinite(rawSpin.wall_min_space_ratio) &&
          rawSpin.wall_min_space_ratio > 0 &&
          rawSpin.wall_min_space_ratio < 1
            ? rawSpin.wall_min_space_ratio
            : DEFAULT_SKILLS_CONFIG.spin.wall_min_space_ratio,
        launch_z_px: nonNegativeNumber(rawSpin.launch_z_px, DEFAULT_SKILLS_CONFIG.spin.launch_z_px),
        vz_px_s:
          typeof rawSpin.vz_px_s === 'number' && Number.isFinite(rawSpin.vz_px_s)
            ? rawSpin.vz_px_s
            : DEFAULT_SKILLS_CONFIG.spin.vz_px_s,
        gravity_px_s2: nonNegativeNumber(rawSpin.gravity_px_s2, DEFAULT_SKILLS_CONFIG.spin.gravity_px_s2),
        color: nonEmptyString(rawSpin.color, DEFAULT_SKILLS_CONFIG.spin.color),
      }),
      bounce: Object.freeze({
        anm2_windup: nonEmptyString(rawBounce.anm2_windup, DEFAULT_SKILLS_CONFIG.bounce.anm2_windup),
        anm2_loop_front: nonEmptyString(
          rawBounce.anm2_loop_front,
          DEFAULT_SKILLS_CONFIG.bounce.anm2_loop_front
        ),
        anm2_loop_back: nonEmptyString(
          rawBounce.anm2_loop_back,
          DEFAULT_SKILLS_CONFIG.bounce.anm2_loop_back
        ),
        anm2_end: nonEmptyString(rawBounce.anm2_end, DEFAULT_SKILLS_CONFIG.bounce.anm2_end),
        shoot_frame: nonNegativeNumber(rawBounce.shoot_frame, DEFAULT_SKILLS_CONFIG.bounce.shoot_frame),
        flick_start_frame: nonNegativeNumber(
          rawBounce.flick_start_frame,
          DEFAULT_SKILLS_CONFIG.bounce.flick_start_frame
        ),
        duration_ms: positiveNumber(rawBounce.duration_ms, DEFAULT_SKILLS_CONFIG.bounce.duration_ms),
        bullet_speed_px_s: baseBounceSpeed,
        pet_speed_px_s: defaultPetSpeed,
        min_pet_speed_px_s: minPetSpeed,
        max_pet_speed_px_s: maxPetSpeed,
        spray_count: positiveInt(rawBounce.spray_count, DEFAULT_SKILLS_CONFIG.bounce.spray_count),
        spray_speed_px_s: positiveNumber(
          rawBounce.spray_speed_px_s,
          DEFAULT_SKILLS_CONFIG.bounce.spray_speed_px_s
        ),
        spray_cone_deg: positiveNumber(rawBounce.spray_cone_deg, DEFAULT_SKILLS_CONFIG.bounce.spray_cone_deg),
        spray_interval_ms: positiveNumber(
          rawBounce.spray_interval_ms,
          DEFAULT_SKILLS_CONFIG.bounce.spray_interval_ms
        ),
        spray_radius_scales: normalizeNumberList(
          rawBounce.spray_radius_scales,
          DEFAULT_SKILLS_CONFIG.bounce.spray_radius_scales
        ),
        spray_tear_anims: normalizeStringList(
          rawBounce.spray_tear_anims,
          DEFAULT_SKILLS_CONFIG.bounce.spray_tear_anims
        ),
        spray_speed_jitter_ratio: Math.min(
          0.8,
          nonNegativeNumber(
            rawBounce.spray_speed_jitter_ratio,
            DEFAULT_SKILLS_CONFIG.bounce.spray_speed_jitter_ratio
          )
        ),
        spray_z_range_px: normalizeRange(
          rawBounce.spray_z_range_px,
          DEFAULT_SKILLS_CONFIG.bounce.spray_z_range_px
        ),
        spray_vz_range_px_s: normalizeRange(
          rawBounce.spray_vz_range_px_s,
          DEFAULT_SKILLS_CONFIG.bounce.spray_vz_range_px_s
        ),
        spray_gravity_px_s2: nonNegativeNumber(
          rawBounce.spray_gravity_px_s2,
          DEFAULT_SKILLS_CONFIG.bounce.spray_gravity_px_s2
        ),
        wall_bounce:
          typeof rawBounce.wall_bounce === 'boolean'
            ? rawBounce.wall_bounce
            : DEFAULT_SKILLS_CONFIG.bounce.wall_bounce,
        stop_on_single_click:
          typeof rawBounce.stop_on_single_click === 'boolean'
            ? rawBounce.stop_on_single_click
            : DEFAULT_SKILLS_CONFIG.bounce.stop_on_single_click,
        color: nonEmptyString(rawBounce.color, DEFAULT_SKILLS_CONFIG.bounce.color),
      }),
    });
  }

  function normalizeEggConfig(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return Object.freeze({
      burst_bullet_count: positiveInt(src.burst_bullet_count, DEFAULT_EGG_CONFIG.burst_bullet_count),
      burst_speed_px_s: positiveNumber(src.burst_speed_px_s, DEFAULT_EGG_CONFIG.burst_speed_px_s),
      burst_radius_px: positiveNumber(src.burst_radius_px, DEFAULT_EGG_CONFIG.burst_radius_px),
      burst_tear_anim: nonEmptyString(src.burst_tear_anim, DEFAULT_EGG_CONFIG.burst_tear_anim),
      smoke_duration_ms: positiveNumber(src.smoke_duration_ms, DEFAULT_EGG_CONFIG.smoke_duration_ms),
      smoke_particle_count: positiveInt(src.smoke_particle_count, DEFAULT_EGG_CONFIG.smoke_particle_count),
      revive_delay_ms: positiveNumber(src.revive_delay_ms, DEFAULT_EGG_CONFIG.revive_delay_ms),
    });
  }

  function normalizePomodoroAlertConfig(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return Object.freeze({
      alert_bounce_ms: positiveNumber(src.alert_bounce_ms, DEFAULT_POMODORO_ALERT_CONFIG.alert_bounce_ms),
      alert_follow_slam:
        typeof src.alert_follow_slam === 'boolean'
          ? src.alert_follow_slam
          : DEFAULT_POMODORO_ALERT_CONFIG.alert_follow_slam,
    });
  }

  function normalizeFluteMotionConfig(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return Object.freeze({
      leave_lift_accel_px_s2: positiveNumber(
        src.leave_lift_accel_px_s2,
        DEFAULT_FLUTE_MOTION_CONFIG.leave_lift_accel_px_s2
      ),
    });
  }

  function normalizeIdleActionsConfig(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    let pool = DEFAULT_IDLE_ACTIONS_CONFIG.pool;
    if (Array.isArray(src.pool) && src.pool.length > 0) {
      const seen = new Set();
      const valid = [];
      for (let i = 0; i < src.pool.length; i += 1) {
        const id = src.pool[i];
        if (typeof id === 'string' && IDLE_ACTION_POOL_IDS.includes(id) && !seen.has(id)) {
          seen.add(id);
          valid.push(id);
        }
      }
      if (valid.length > 0) {
        pool = Object.freeze(valid);
      }
    }
    const waitMinMs = positiveNumber(src.wait_min_ms, DEFAULT_IDLE_ACTIONS_CONFIG.wait_min_ms);
    const waitMaxMs = Math.max(
      waitMinMs,
      positiveNumber(src.wait_max_ms, DEFAULT_IDLE_ACTIONS_CONFIG.wait_max_ms)
    );
    const durationMinMs = positiveNumber(
      src.duration_min_ms,
      DEFAULT_IDLE_ACTIONS_CONFIG.duration_min_ms
    );
    const durationMaxMs = Math.max(
      durationMinMs,
      positiveNumber(src.duration_max_ms, DEFAULT_IDLE_ACTIONS_CONFIG.duration_max_ms)
    );
    const feedHappyDurationMs = positiveNumber(
      src.feed_happy_duration_ms,
      DEFAULT_IDLE_ACTIONS_CONFIG.feed_happy_duration_ms
    );
    const feedHappySfx = nonEmptyString(
      src.feed_happy_sfx,
      DEFAULT_IDLE_ACTIONS_CONFIG.feed_happy_sfx
    );
    return Object.freeze({
      pool,
      wait_min_ms: waitMinMs,
      wait_max_ms: waitMaxMs,
      duration_min_ms: durationMinMs,
      duration_max_ms: durationMaxMs,
      feed_happy_duration_ms: feedHappyDurationMs,
      feed_happy_sfx: feedHappySfx,
    });
  }

  function defaultNow() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  class PetStateMachine {
    constructor(options = {}) {
      const {
        eventBus,
        skillsConfig = null,
        eggConfig = null,
        pomodoroConfig = null,
        fluteConfig = null,
        idleActionsConfig = null,
        anm2Data = null,
        enableSkills = undefined,
        getAnchor = () => ({ x: 0, y: 0 }),
        getPetCenter = null,
        getMousePosition = () => null,
        getGroundOffsetY = () => 0,
        getViewportBounds = () => ({ width: 1280, height: 720, margin: 38 }),
        getTearTheme = () => 'red',
        tearMods = null,
        onPositionChange = null,
        onSpawnBullet = null,
        onSpawnStain = null,
        onSpawnSmoke = null,
        onSpawnCoin = null,
        onSlamImpact = null,
        onQuitReady = null,
        now = defaultNow,
        rng = null,
        random = Math.random,
      } = options;

      if (!eventBus || typeof eventBus.on !== 'function' || typeof eventBus.emit !== 'function') {
        throw new TypeError('PetStateMachine requires an eventBus with on() and emit()');
      }

      this._eventBus = eventBus;
      this._skills = normalizeSkillsConfig(skillsConfig);
      this._egg = normalizeEggConfig(eggConfig);
      this._pomodoroAlert = normalizePomodoroAlertConfig(pomodoroConfig);
      this._fluteMotion = normalizeFluteMotionConfig(fluteConfig);
      this._idleActions = normalizeIdleActionsConfig(idleActionsConfig);
      this._anm2 = anm2Data && typeof anm2Data === 'object' ? anm2Data : null;
      this._skillsEnabled =
        typeof enableSkills === 'boolean'
          ? enableSkills
          : Boolean(skillsConfig || typeof onSpawnBullet === 'function' || typeof onSpawnStain === 'function');
      this._getAnchor = typeof getAnchor === 'function' ? getAnchor : () => ({ x: 0, y: 0 });
      this._getPetCenter = typeof getPetCenter === 'function' ? getPetCenter : this._getAnchor;
      this._getMousePosition = typeof getMousePosition === 'function' ? getMousePosition : () => null;
      this._getGroundOffsetY = typeof getGroundOffsetY === 'function' ? getGroundOffsetY : () => 0;
      this._getViewportBounds =
        typeof getViewportBounds === 'function'
          ? getViewportBounds
          : () => ({ width: 1280, height: 720, margin: 38 });
      this._getTearTheme = typeof getTearTheme === 'function' ? getTearTheme : () => 'red';
      this._tearMods = this._normalizeTearMods(tearMods);
      this._onPositionChange = typeof onPositionChange === 'function' ? onPositionChange : null;
      this._onSpawnBullet = typeof onSpawnBullet === 'function' ? onSpawnBullet : null;
      this._onSpawnStain = typeof onSpawnStain === 'function' ? onSpawnStain : null;
      this._onSpawnSmoke = typeof onSpawnSmoke === 'function' ? onSpawnSmoke : null;
      this._onSpawnCoin = typeof onSpawnCoin === 'function' ? onSpawnCoin : null;
      this._onSlamImpact = typeof onSlamImpact === 'function' ? onSlamImpact : null;
      this._onQuitReady = typeof onQuitReady === 'function' ? onQuitReady : null;
      this._now = typeof now === 'function' ? now : defaultNow;
      this._random = typeof rng === 'function' ? rng : typeof random === 'function' ? random : Math.random;

      this._state = 'idle';
      this._lastGesture = null;
      this._feedback = null;
      this._skillRuntime = null;
      this._introDescendActive = false;
      this._pendingPomodoroAlert = false;
      this._quitting = false;

      // .anm2 播放状态（30 FPS 权威时间轴）
      this._animName = 'Idle';
      this._animTick = 0;
      this._facingFlipX = false;
      this._movingUp = false;
      this._petVisible = true;
      this._extraLiftPx = 0;

      // IDLE 桌面静置自主动作子层（约 5 分钟触发一次，0ms 可打断，不改变状态机状态与碰撞圆）
      // Batch 7：三维状态阶梯联动（默认中性 50 保持历史单测基线，实机经 setCareStatus 实时同步活力/饱腹/心情）
      this._careStatus = { vitality: 50, fullness: 50, mood: 50 };
      this._microExpression = null;
      this._hurtFaceOverride = null;
      this._lastIdleActionId = null;
      this._lastFeedHappyActionId = null;
      this._dragExpression = null;
      this._lastDragActionId = null;
      this._microCooldownMs = this._resetIdleActionCooldown();

      // 占位回退动画辅参数
      this._wingPhase = 0;
      this._limbPhase = 0;

      /** @type {Array<() => void>} */
      this._unsubscribers = [];

      this._bindEvents();
    }

    _normalizeTearMods(raw) {
      if (!raw || typeof raw !== 'object') {
        return {
          spoonBender: false,
          rubberCement: false,
          parasite: false,
          fruitCake: false,
          soyMilk: false,
        };
      }
      return {
        spoonBender: Boolean(raw.spoonBender),
        rubberCement: Boolean(raw.rubberCement),
        parasite: Boolean(raw.parasite),
        fruitCake: Boolean(raw.fruitCake),
        soyMilk: Boolean(raw.soyMilk),
      };
    }

    setTearMods(mods) {
      this._tearMods = this._normalizeTearMods(mods);
      return Object.assign({}, this._tearMods);
    }

    getTearMods() {
      return Object.assign({}, this._tearMods);
    }

    /**
     * 同步三维养成状态（活力 / 饱腹 / 心情）以驱动待机冷却倍率与预警态微表情倾向：
     *   - 活力 >= 80：自主待机/发招冷却缩短 15%（0.85×）
     *   - 活力 < 30：自主动作间隔拉长 25%（1.25×），待机偶发犯困微表情（sleepy_chill）
     *   - 饱腹 < 30：待机偶发馋嘴/委屈微表情（shy_pout）
     */
    setCareStatus(status) {
      if (!status || typeof status !== 'object') return this.getCareStatus();
      const clamp100 = (v, fb) =>
        typeof v === 'number' && Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v))) : fb;
      const prevMult = this.getIdleCooldownMultiplier();
      this._careStatus = {
        vitality: clamp100(status.vitality, this._careStatus.vitality),
        fullness: clamp100(status.fullness, this._careStatus.fullness),
        mood: clamp100(status.mood, this._careStatus.mood),
      };
      const nextMult = this.getIdleCooldownMultiplier();
      if (prevMult !== nextMult && Number.isFinite(this._microCooldownMs) && this._microCooldownMs > 0) {
        this._microCooldownMs = Math.max(1000, Math.round((this._microCooldownMs / prevMult) * nextMult));
      }
      return this.getCareStatus();
    }

    getCareStatus() {
      return Object.assign({}, this._careStatus);
    }

    getIdleCooldownMultiplier() {
      const vit = this._careStatus && Number.isFinite(this._careStatus.vitality) ? this._careStatus.vitality : 50;
      if (vit >= 80) return 0.85;
      if (vit < 30) return 1.25;
      return 1.0;
    }

    isSoyMilkActive() {
      return Boolean(this._tearMods && this._tearMods.soyMilk);
    }

    _rand01() {
      const v = this._random();
      if (!Number.isFinite(v)) return 0.5;
      return Math.min(0.999999, Math.max(0, v));
    }

    _emitAudio(name, timestamp) {
      if (typeof name !== 'string' || name.length === 0) return;
      this._eventBus.emit('audio:play', {
        name,
        timestamp: Number.isFinite(timestamp) ? timestamp : this._now(),
      });
    }

    setAnm2Data(anm2Data) {
      this._anm2 = anm2Data && typeof anm2Data === 'object' ? anm2Data : null;
    }

    _getFps() {
      return this._anm2 && Number.isFinite(this._anm2.fps) && this._anm2.fps > 0
        ? this._anm2.fps
        : DEFAULT_FPS;
    }

    _getAnimDurationTicks(name) {
      if (this._anm2 && this._anm2.animations && this._anm2.animations[name]) {
        return this._anm2.animations[name].durationTicks;
      }
      return FALLBACK_ANIM_TICKS[name] || 16;
    }

    _getTriggerFrame(animName, eventId, fallbackFrame) {
      if (this._anm2 && this._anm2.animations && this._anm2.animations[animName]) {
        const triggers = this._anm2.animations[animName].triggers || [];
        const found = triggers.find((t) => t.eventId === eventId);
        if (found && Number.isFinite(found.atFrame)) return found.atFrame;
      }
      return fallbackFrame;
    }

    _getShootFrame(animName, fallbackFrame) {
      return this._getTriggerFrame(animName, 1, fallbackFrame);
    }

    _safeAnchor() {
      const raw = this._getAnchor();
      if (raw && Number.isFinite(raw.x) && Number.isFinite(raw.y)) {
        return { x: raw.x, y: raw.y };
      }
      return { x: 0, y: 0 };
    }

    _safePetCenter() {
      const raw = this._getPetCenter();
      if (raw && Number.isFinite(raw.x) && Number.isFinite(raw.y)) {
        return { x: raw.x, y: raw.y };
      }
      return this._safeAnchor();
    }

    _getClampedBounds() {
      const rawBounds = this._getViewportBounds();
      const width = rawBounds && Number.isFinite(rawBounds.width) && rawBounds.width > 0 ? rawBounds.width : 1280;
      const height = rawBounds && Number.isFinite(rawBounds.height) && rawBounds.height > 0 ? rawBounds.height : 720;
      const margin = rawBounds && Number.isFinite(rawBounds.margin) && rawBounds.margin >= 0 ? rawBounds.margin : 38;
      return {
        minX: Math.min(width / 2, margin),
        maxX: Math.max(width / 2, width - margin),
        minY: Math.min(height / 2, margin),
        maxY: Math.max(height / 2, height - margin),
      };
    }

    _safeGroundPoint(anchor = this._safeAnchor()) {
      const offsetY = this._getGroundOffsetY();
      return {
        x: anchor.x,
        y: anchor.y + (Number.isFinite(offsetY) ? offsetY : 0),
      };
    }

    _setAnimation(name, startTick = 0) {
      this._animName = name;
      this._animTick = Math.max(0, Number.isFinite(startTick) ? startTick : 0);
    }

    _resetIdleActionCooldown() {
      const minMs = this._idleActions.wait_min_ms;
      const maxMs = this._idleActions.wait_max_ms;
      const baseMs = minMs + this._rand01() * (maxMs - minMs);
      this._microCooldownMs = Math.round(baseMs * this.getIdleCooldownMultiplier());
      return this._microCooldownMs;
    }

    _pickIdleActionId(lastActionId = null, options = null) {
      const pool = this._idleActions.pool;
      if (!pool || pool.length === 0) return MICRO_EXPRESSION_IDS[0];
      if (pool.length === 1) return pool[0];

      // 预警态（< 30）待机自主微表情倾向（仅待机自主触发使用，喂食/拖拽仍保持全池均匀抽样）
      const useStatusBias = Boolean(options && options.applyStatusBias);
      if (useStatusBias && this._careStatus) {
        const lowVit = this._careStatus.vitality < 30 && pool.includes('sleepy_chill');
        const lowFull = this._careStatus.fullness < 30 && pool.includes('shy_pout');
        if (lowVit || lowFull) {
          const roll = this._rand01();
          if (lowVit && lowFull) {
            if (roll < 0.35) return 'sleepy_chill';
            if (roll < 0.7) return 'shy_pout';
          } else if (lowVit && roll < 0.55) {
            return 'sleepy_chill';
          } else if (lowFull && roll < 0.55) {
            return 'shy_pout';
          }
        }
      }

      const candidates =
        typeof lastActionId === 'string' && lastActionId.length > 0
          ? pool.filter((id) => id !== lastActionId)
          : pool;
      const list = candidates.length > 0 ? candidates : pool;
      const idx = Math.min(list.length - 1, Math.floor(this._rand01() * list.length));
      return list[idx];
    }

    _clearMicroExpression() {
      this._microExpression = null;
      this._resetIdleActionCooldown();
    }

    _clearDragExpression() {
      this._dragExpression = null;
    }

    _startDragExpression() {
      const actionId = this._pickIdleActionId(this._lastDragActionId);
      this._lastDragActionId = actionId;
      this._dragExpression = {
        id: actionId,
        elapsedMs: 0,
        durationMs: this._idleActions.feed_happy_duration_ms,
        flipX: this._rand01() < 0.5,
      };
      return this._dragExpression;
    }

    _clearSkillRuntime() {
      this._skillRuntime = null;
      this._introDescendActive = false;
      this._facingFlipX = false;
      this._movingUp = false;
      this._petVisible = true;
      this._extraLiftPx = 0;
      this._clearMicroExpression();
      this._clearDragExpression();
      this._setAnimation('Idle', 0);
    }

    /**
     * 当前是否允许响应宠物本体左键手势（spared / hidden / quitting 下严格屏蔽）。
     */
    isPetInteractive() {
      return !this._quitting && this._state !== 'spared' && this._state !== 'hidden';
    }

    isPetVisible() {
      return this._petVisible;
    }

    getSubPhase() {
      return this._skillRuntime && this._skillRuntime.subPhase ? this._skillRuntime.subPhase : null;
    }

    /**
     * 首次启动时可选播放一次原版 Descend 降落登场（不离开 idle 状态，落地无缝衔接 Idle）。
     */
    playIntroDescend() {
      if (this._state !== 'idle' || this._quitting) return false;
      this._introDescendActive = true;
      this._petVisible = true;
      this._extraLiftPx = 0;
      this._setAnimation('Descend', 0);
      return true;
    }

    _bindEvents() {
      const bus = this._eventBus;

      this._unsubscribers.push(
        bus.on('pet:drag_start', (payload) => {
          if (!this.isPetInteractive()) return;
          const ts = payload && Number.isFinite(payload.timestamp) ? payload.timestamp : this._now();
          this._recordGesture('pet:drag_start', payload);
          this._clearSkillRuntime();
          this._transition('dragging', ts);
          this._startDragExpression();
        }),

        bus.on('pet:drag_end', (payload) => {
          const ts = payload && Number.isFinite(payload.timestamp) ? payload.timestamp : this._now();
          this._recordGesture('pet:drag_end', payload);
          this._clearDragExpression();
          if (this._state === 'dragging') {
            this._transition('idle', ts);
          }
        }),

        bus.on('pet:single_click', (payload) => {
          if (!this.isPetInteractive()) return;
          const ts = payload && Number.isFinite(payload.timestamp) ? payload.timestamp : this._now();
          this._recordGesture('pet:single_click', payload);
          if (!this._skillsEnabled) {
            this._triggerFeedback('pet:single_click', payload);
            return;
          }

          // bounce 状态收到单击：仅执行刹停，绝不触发大坐
          if (this._state === 'bounce' && this._skills.bounce.stop_on_single_click) {
            this.brakeBounce(ts);
            return;
          }

          if (this._state === 'idle' || this._state === 'happy') {
            this._clearSkillRuntime();
            this._triggerFeedback('pet:single_click', payload);
            this._startSlam(ts);
          }
        }),

        bus.on('pet:double_click', (payload) => {
          if (!this.isPetInteractive()) return;
          this._recordGesture('pet:double_click', payload);
          // 0ms 打断待机微表情
          this._clearMicroExpression();
        }),

        bus.on('pet:triple_click', (payload) => {
          if (!this.isPetInteractive()) return;
          const ts = payload && Number.isFinite(payload.timestamp) ? payload.timestamp : this._now();
          this._recordGesture('pet:triple_click', payload);
          if (!this._skillsEnabled) {
            this._triggerFeedback('pet:triple_click', payload);
            return;
          }

          if (this._state === 'idle' || this._state === 'happy') {
            this._clearSkillRuntime();
            this._triggerFeedback('pet:triple_click', payload);
            this._startSpin(payload, ts);
          }
        }),

        bus.on('pet:long_press', (payload) => {
          if (!this.isPetInteractive()) return;
          const ts = payload && Number.isFinite(payload.timestamp) ? payload.timestamp : this._now();
          this._recordGesture('pet:long_press', payload);
          if (!this._skillsEnabled) {
            this._triggerFeedback('pet:long_press', payload);
            return;
          }

          if (this._state === 'idle' || this._state === 'happy') {
            this._clearSkillRuntime();
            this._triggerFeedback('pet:long_press', payload);
            this._startBounce(null, ts);
          }
        }),

        bus.on('pet:flick', (payload) => {
          if (!this.isPetInteractive()) return;
          const ts = payload && Number.isFinite(payload.timestamp) ? payload.timestamp : this._now();
          this._recordGesture('pet:flick', payload);
          if (!this._skillsEnabled) {
            this._triggerFeedback('pet:flick', payload);
            return;
          }

          if (this._state === 'idle' || this._state === 'happy') {
            this._clearSkillRuntime();
            this._triggerFeedback('pet:flick', payload);
            this._startBounce(payload, ts);
          }
        }),

        // M5.1/M5.2：喂食成功从桌面自带静置动作池随机抽取一个动作展示 + 糖梅溜溜笛音效（严格守卫非待机/不可交互状态，允许连续投喂刷新展示且可随时被交互打断；支持透传 fromCard/fromPill 严防二次掉落套娃）
        bus.on('pet:feed_happy', (payload) => {
          if (!this.isPetInteractive() || (this._state !== 'idle' && this._state !== 'happy')) return;
          const ts = payload && Number.isFinite(payload.timestamp) ? payload.timestamp : this._now();
          this._recordGesture('pet:feed_happy', payload);
          this._startHappy(ts, {
            fromCard: Boolean(payload && payload.fromCard),
            fromPill: Boolean(payload && payload.fromPill),
            fromChest: Boolean(payload && payload.fromChest),
            suppressSfx: Boolean(payload && payload.suppressSfx),
          });
        }),

        // M5：控制面板一键触发招式（仅 idle 可交互态接受，严格守卫招式互斥）
        bus.on('skill:trigger', (payload) => {
          if (!this._skillsEnabled || !this.isPetInteractive() || this._state !== 'idle') return;
          const skill = payload && typeof payload.skill === 'string' ? payload.skill : '';
          const ts = payload && Number.isFinite(payload.timestamp) ? payload.timestamp : this._now();
          this._introDescendActive = false;
          if (skill === 'slam') {
            this._triggerFeedback('pet:single_click', payload);
            this._startSlam(ts);
          } else if (skill === 'spin') {
            this._triggerFeedback('pet:triple_click', payload);
            this._startSpin(null, ts);
          } else if (skill === 'bounce') {
            this._triggerFeedback('pet:long_press', payload);
            this._startBounce(null, ts, { fastStart: true });
          }
        }),

        // M4：5 秒连点 20 下隐藏击破彩蛋
        bus.on('egg:defeat', (payload) => {
          if (!this._skillsEnabled || !this.isPetInteractive()) return;
          const ts = payload && Number.isFinite(payload.timestamp) ? payload.timestamp : this._now();
          this._recordGesture('egg:defeat', payload);
          this._startDefeated(ts);
        }),

        // M4：和平饶恕收起（Leave 挥手飞走 → 溜溜笛隐藏态）
        bus.on('flute:collapse', (payload) => {
          if (this._quitting || this._state === 'spared' || this._state === 'hidden') return;
          const ts = payload && Number.isFinite(payload.timestamp) ? payload.timestamp : this._now();
          this._startSpareLeave(ts, false);
        }),

        // M4：吹响溜溜笛召回（幂等：若已在 summoning 则不重复播放音效或重置动画）
        bus.on('flute:summon', (payload) => {
          if (this._quitting || this._state !== 'spared') return;
          if (this._skillRuntime && this._skillRuntime.kind === 'spared' && this._skillRuntime.subPhase === 'summoning') {
            return;
          }
          const ts = payload && Number.isFinite(payload.timestamp) ? payload.timestamp : this._now();
          this._startFluteSummon(ts);
        }),

        // M4：番茄钟倒计时归零满屏弹幕提醒（跨模式自动召回/复活后补放）
        bus.on('pomodoro:finish', (payload) => {
          if (!this._skillsEnabled || this._quitting) return;
          const ts = payload && Number.isFinite(payload.timestamp) ? payload.timestamp : this._now();

          if (this._state === 'spared') {
            this._pendingPomodoroAlert = true;
            // 若外部 FluteMode 尚未触发召回，此处幂等确保立刻吹笛召回
            if (!this._skillRuntime || this._skillRuntime.subPhase !== 'summoning') {
              this._eventBus.emit('flute:summon', { reason: 'pomodoro', timestamp: ts });
            }
            return;
          }

          if (this._state === 'hidden') {
            this._pendingPomodoroAlert = true;
            return;
          }

          this._startPomodoroAlert(ts);
        }),

        // M4：优雅退出（可见态播 Leave 挥手后通知主进程退出；已隐藏态立刻回调退出）
        bus.on('app:quit_request', (payload) => {
          if (this._quitting) return;
          const ts = payload && Number.isFinite(payload.timestamp) ? payload.timestamp : this._now();
          this._quitting = true;
          this._pendingPomodoroAlert = false;

          if (!this._petVisible || (this._state === 'spared' && this.getSubPhase() === 'flute')) {
            if (this._onQuitReady) this._onQuitReady();
            return;
          }
          if (this._state === 'spared' && this._skillRuntime && this._skillRuntime.subPhase === 'leaving') {
            this._skillRuntime.quitAfterLeave = true;
            return;
          }
          this._startSpareLeave(ts, true);
        })
      );
    }

    _transition(nextState, timestamp, meta = null) {
      if (this._state === nextState) return false;
      if (nextState !== 'idle') {
        this._clearMicroExpression();
      }
      if (nextState !== 'dragging') {
        this._clearDragExpression();
      }
      const from = this._state;
      this._state = nextState;
      const payload = {
        from,
        to: nextState,
        timestamp: Number.isFinite(timestamp) ? timestamp : this._now(),
      };
      if (meta && meta.isBombKnockback === true) {
        payload.isBombKnockback = true;
      }
      if (meta && meta.fromCard === true) {
        payload.fromCard = true;
      }
      if (meta && meta.fromPill === true) {
        payload.fromPill = true;
      }
      if (meta && meta.fromChest === true) {
        payload.fromChest = true;
      }
      if (meta && meta.isReminder === true) {
        payload.isReminder = true;
      }
      this._eventBus.emit('pet:state_change', payload);
      return true;
    }

    _recordGesture(eventName, payload) {
      const ts = payload && Number.isFinite(payload.timestamp) ? payload.timestamp : this._now();
      this._lastGesture = {
        event: eventName,
        payload: payload && typeof payload === 'object' ? Object.assign({}, payload) : null,
        timestamp: ts,
      };
    }

    _triggerFeedback(eventName, payload) {
      const style = GESTURE_FEEDBACK_STYLE[eventName];
      if (!style) return;
      const ts = payload && Number.isFinite(payload.timestamp) ? payload.timestamp : this._now();
      this._feedback = {
        event: eventName,
        label: style.label,
        color: style.color,
        startedAt: ts,
        until: ts + FEEDBACK_DURATION_MS,
      };
    }

    // ======================== 招式与 M4/M5.1 演出启动 ========================

    _startHappy(timestamp, overrides = null) {
      const actionId = this._pickIdleActionId(this._lastFeedHappyActionId);
      this._lastFeedHappyActionId = actionId;
      const flipX = this._rand01() < 0.5;
      const durationMs = this._idleActions.feed_happy_duration_ms;
      const fromCard = Boolean(overrides && overrides.fromCard);
      const fromPill = Boolean(overrides && overrides.fromPill);
      const fromChest = Boolean(overrides && overrides.fromChest);
      const suppressSfx = Boolean(overrides && overrides.suppressSfx);

      this._introDescendActive = false;
      this._petVisible = true;
      this._extraLiftPx = 0;
      this._facingFlipX = false;
      this._movingUp = false;
      this._clearMicroExpression();
      this._skillRuntime = {
        kind: 'happy',
        actionId,
        animName: 'Idle',
        elapsedMs: 0,
        durationMs,
        flipX,
        fromCard,
        fromPill,
        fromChest,
      };
      this._setAnimation('Idle', 0);
      if (!suppressSfx) {
        this._emitAudio(this._idleActions.feed_happy_sfx, timestamp);
      }
      this._transition(
        'happy',
        timestamp,
        fromCard || fromPill || fromChest ? { fromCard, fromPill, fromChest } : null
      );
    }

    _startSlam(timestamp, overrides = null) {
      const cfg = this._skills.slam;
      const animName = cfg.anm2_name;
      const durationTicks = this._getAnimDurationTicks(animName);
      const shootFrame = this._getShootFrame(animName, cfg.shoot_frame);
      const fromCard = Boolean(overrides && overrides.fromCard);
      const fromPill = Boolean(overrides && overrides.fromPill);
      const fromChest = Boolean(overrides && overrides.fromChest);
      const isReminder = Boolean(overrides && overrides.isReminder);

      this._introDescendActive = false;
      this._petVisible = true;
      this._extraLiftPx = 0;
      this._skillRuntime = {
        kind: 'slam',
        animName,
        durationTicks,
        shootFrame,
        shotFired: false,
        fromCard,
        fromPill,
        fromChest,
        isReminder,
        soyStreamActive: false,
        soyElapsedMs: 0,
        soyCarryMs: 0,
        soyDurationMs: 480,
        soyIntervalMs: 24,
        soyTargetCount: 52,
        soyEmittedCount: 0,
        soyPulseIndex: 0,
        soyBaseAngle: 0,
      };
      this._facingFlipX = false;
      this._setAnimation(animName, 0);
      this._transition('slam', timestamp, { fromCard, fromPill, fromChest, isReminder });
    }

    _startSpin(payload, timestamp, overrides = null) {
      const cfg = this._skills.spin;
      const animName = cfg.anm2_name;
      const durationTicks = this._getAnimDurationTicks(animName);
      const shootFrame = this._getShootFrame(animName, cfg.shoot_frame);
      const bounds = this._getClampedBounds();

      const hasPayloadCenter =
        payload && Number.isFinite(payload.petX) && Number.isFinite(payload.petY);
      const rawStart = hasPayloadCenter ? { x: payload.petX, y: payload.petY } : this._safePetCenter();
      const startX = Math.min(bounds.maxX, Math.max(bounds.minX, rawStart.x));
      const startY = Math.min(bounds.maxY, Math.max(bounds.minY, rawStart.y));

      let clickX = Number.NaN;
      let clickY = Number.NaN;
      if (payload && Number.isFinite(payload.x) && Number.isFinite(payload.y)) {
        clickX = payload.x;
        clickY = payload.y;
      } else {
        const mousePos = this._getMousePosition();
        if (mousePos && Number.isFinite(mousePos.x) && Number.isFinite(mousePos.y)) {
          clickX = mousePos.x;
          clickY = mousePos.y;
        }
      }

      let ux = 0;
      let uy = 0;
      let usedCenterFallback = false;
      if (Number.isFinite(clickX) && Number.isFinite(clickY)) {
        const dx = clickX - startX;
        const dy = clickY - startY;
        const dist = Math.hypot(dx, dy);
        if (dist >= cfg.center_deadzone_px) {
          ux = dx / dist;
          uy = dy / dist;
        } else {
          usedCenterFallback = true;
        }
      } else {
        usedCenterFallback = true;
      }

      if (usedCenterFallback) {
        const fallbackAngle = this._rand01() * Math.PI * 2;
        ux = Math.cos(fallbackAngle);
        uy = Math.sin(fallbackAngle);
      }

      const glideDist = cfg.glide_distance_px;
      const minAxisSpace = glideDist * cfg.wall_min_space_ratio;
      const spaceLeft = startX - bounds.minX;
      const spaceRight = bounds.maxX - startX;
      const spaceUp = startY - bounds.minY;
      const spaceDown = bounds.maxY - startY;
      let wallDeflected = false;

      if (ux > 0 && spaceRight < minAxisSpace && spaceLeft > spaceRight) {
        ux = -ux;
        wallDeflected = true;
      } else if (ux < 0 && spaceLeft < minAxisSpace && spaceRight > spaceLeft) {
        ux = -ux;
        wallDeflected = true;
      }

      if (uy > 0 && spaceDown < minAxisSpace && spaceUp > spaceDown) {
        uy = -uy;
        wallDeflected = true;
      } else if (uy < 0 && spaceUp < minAxisSpace && spaceDown > spaceUp) {
        uy = -uy;
        wallDeflected = true;
      }

      const targetX = Math.min(bounds.maxX, Math.max(bounds.minX, startX + ux * glideDist));
      const targetY = Math.min(bounds.maxY, Math.max(bounds.minY, startY + uy * glideDist));
      const glideDx = targetX - startX;
      const glideDy = targetY - startY;

      const spinDir = ux < 0 ? -1 : 1;
      const facingFlipX = spinDir < 0;

      const glideStartFrame = Math.min(durationTicks - 1, cfg.glide_start_frame);
      const glideEndFrame = Math.min(durationTicks, Math.max(glideStartFrame + 1, cfg.glide_end_frame));

      const baseBulletCount = Math.max(12, Math.min(14, cfg.bullet_count));
      const bulletCount = this.isSoyMilkActive()
        ? Math.min(42, Math.max(36, Math.round(baseBulletCount * 3)))
        : baseBulletCount;
      const emitStepMs = bulletCount > 1 ? cfg.emit_duration_ms / (bulletCount - 1) : cfg.emit_duration_ms;

      const fromCard = Boolean(overrides && overrides.fromCard);
      const fromPill = Boolean(overrides && overrides.fromPill);
      const fromChest = Boolean(overrides && overrides.fromChest);
      const isReminder = Boolean(overrides && overrides.isReminder);

      this._introDescendActive = false;
      this._petVisible = true;
      this._extraLiftPx = 0;
      this._skillRuntime = {
        kind: 'spin',
        animName,
        durationTicks,
        shootFrame,
        fromCard,
        fromPill,
        fromChest,
        isReminder,
        spinDir,
        facingFlipX,
        dirX: ux,
        dirY: uy,
        usedCenterFallback,
        wallDeflected,
        startX,
        startY,
        currentX: startX,
        currentY: startY,
        glideDx,
        glideDy,
        glideStartFrame,
        glideEndFrame,
        emitStarted: false,
        emitCarryMs: 0,
        emitStepMs,
        emittedCount: 0,
        bulletCount,
        startAngleDeg: spinDir > 0 ? 0 : 180,
      };

      if (this._onPositionChange) {
        this._onPositionChange({ x: startX, y: startY });
      }

      this._facingFlipX = facingFlipX;
      this._setAnimation(animName, 0);
      this._transition('spin', timestamp, { fromCard, fromPill, fromChest, isReminder });
    }

    _pickDiagonalLaunchVelocity(speed) {
      const quadrant = Math.min(3, Math.floor(this._rand01() * 4));
      const offsetDeg = 30 + this._rand01() * 30;
      const rad = ((quadrant * 90 + offsetDeg) * Math.PI) / 180;
      return {
        vx: Math.cos(rad) * speed,
        vy: Math.sin(rad) * speed,
      };
    }

    _startBounce(flickPayload, timestamp, overrides = null) {
      const cfg = this._skills.bounce;
      const startPos = this._safeAnchor();
      const isFlick = Boolean(
        flickPayload &&
          Number.isFinite(flickPayload.vx) &&
          Number.isFinite(flickPayload.vy) &&
          Math.hypot(flickPayload.vx, flickPayload.vy) > 1e-3
      );

      let vx = 0;
      let vy = 0;
      if (isFlick) {
        const rawSpeed = Math.hypot(flickPayload.vx, flickPayload.vy);
        const clampedSpeed = Math.min(cfg.max_pet_speed_px_s, Math.max(cfg.min_pet_speed_px_s, rawSpeed));
        const ratio = clampedSpeed / rawSpeed;
        vx = flickPayload.vx * ratio;
        vy = flickPayload.vy * ratio;
      } else {
        const vel = this._pickDiagonalLaunchVelocity(cfg.pet_speed_px_s);
        vx = vel.vx;
        vy = vel.vy;
      }

      const windupAnim = cfg.anm2_windup;
      const windupDurationTicks = this._getAnimDurationTicks(windupAnim);
      const shootFrame = this._getShootFrame(windupAnim, cfg.shoot_frame);
      const fastStart = Boolean(overrides && overrides.fastStart);
      const startTick =
        isFlick || fastStart ? Math.min(Math.max(0, shootFrame - 2), cfg.flick_start_frame) : 0;
      const durationMs =
        overrides && Number.isFinite(overrides.durationMs) && overrides.durationMs > 0
          ? overrides.durationMs
          : cfg.duration_ms;

      const isBombKnockback = Boolean(overrides && overrides.isBombKnockback);
      const forceHurtFace = Boolean(overrides && overrides.forceHurtFace);
      const fromCard = Boolean(overrides && overrides.fromCard);
      const fromPill = Boolean(overrides && overrides.fromPill);
      const fromChest = Boolean(overrides && overrides.fromChest);
      const isReminder = Boolean(overrides && overrides.isReminder);

      this._introDescendActive = false;
      this._petVisible = true;
      this._extraLiftPx = 0;
      this._skillRuntime = {
        kind: 'bounce',
        subPhase: 'windup',
        windupDurationTicks,
        shootFrame,
        launched: false,
        flightElapsedMs: 0,
        sprayCarryMs: 0,
        sfxCarryMs: 0,
        coinDropsCount: 0,
        durationMs,
        followUpSlam: Boolean(overrides && overrides.followUpSlam),
        isBombKnockback,
        forceHurtFace,
        fromCard,
        fromPill,
        fromChest,
        isReminder,
        endDurationTicks: this._getAnimDurationTicks(cfg.anm2_end),
        x: startPos.x,
        y: startPos.y,
        vx,
        vy,
      };

      this._facingFlipX = vx < 0;
      this._movingUp = vy < 0;
      this._setAnimation(windupAnim, startTick);
      this._transition('bounce', timestamp, {
        isBombKnockback,
        fromCard,
        fromPill,
        fromChest,
        isReminder,
      });
    }

    /**
     * 当前是否处于退出挥手/关闭流程中。
     */
    isQuitting() {
      return Boolean(this._quitting);
    }

    /**
     * 被超级即爆炸弹炸飞的滑稽弹飞彩蛋（不扣状态、不产币、不二次触发炸弹防套娃）。
     */
    triggerBombKnockback(spec = {}, timestamp = this._now()) {
      if (this._quitting || !this._skillsEnabled || !this.isPetInteractive() || !this._petVisible) return false;
      const ts = Number.isFinite(timestamp) ? timestamp : this._now();
      const petPos = this._safePetCenter();
      const fromX = Number.isFinite(spec.bombX) ? spec.bombX : petPos.x;
      const fromY = Number.isFinite(spec.bombY) ? spec.bombY : petPos.y;
      let dx = petPos.x - fromX;
      let dy = petPos.y - fromY;
      let dist = Math.hypot(dx, dy);
      if (dist < 1e-2) {
        const angle = this._rand01() * Math.PI * 2;
        dx = Math.cos(angle);
        dy = Math.sin(angle);
        dist = 1;
      }
      const speed =
        typeof spec.speedPxS === 'number' && Number.isFinite(spec.speedPxS) && spec.speedPxS > 0
          ? spec.speedPxS
          : 540;
      const durationMs =
        typeof spec.durationMs === 'number' && Number.isFinite(spec.durationMs) && spec.durationMs > 0
          ? spec.durationMs
          : 1400;

      if (this._state === 'dragging') {
        this._clearDragExpression();
      }
      this._clearSkillRuntime();
      this._startBounce(
        { vx: (dx / dist) * speed, vy: (dy / dist) * speed },
        ts,
        {
          durationMs,
          fastStart: true,
          isBombKnockback: true,
        }
      );
      if (this._skillRuntime && this._skillRuntime.kind === 'bounce') {
        this._skillRuntime.isBombKnockback = true;
      }
      return true;
    }

    /**
     * 塔罗牌衍生的安全招式演出（带 fromCard: true 标记，绝不掉落普通硬币、绝不二次进入全局掉落轮盘）。
     */
    triggerCardSkill(skill, options = null, timestamp = this._now()) {
      if (!this._skillsEnabled || !this.isPetInteractive() || !this._petVisible) return false;
      if (this._state !== 'idle' && this._state !== 'happy') return false;
      const ts = Number.isFinite(timestamp) ? timestamp : this._now();
      const opts = options && typeof options === 'object' ? options : {};
      this._clearSkillRuntime();
      if (skill === 'slam') {
        this._startSlam(ts, { fromCard: true });
        return true;
      }
      if (skill === 'spin') {
        this._startSpin(null, ts, { fromCard: true });
        return true;
      }
      if (skill === 'bounce') {
        this._startBounce(null, ts, {
          durationMs: Number.isFinite(opts.durationMs) && opts.durationMs > 0 ? opts.durationMs : 2200,
          fastStart: true,
          fromCard: true,
        });
        return true;
      }
      return false;
    }

    /**
     * 塔罗牌「XIII-死神」衍生原版 Death 哭脸亡语演出（携带 fromCard: true，绝不触发任何二次掉落）。
     * 处于拖拽、溜溜笛饶恕、隐藏/死亡或退出态时安全跳过，不卡死状态机。
     */
    triggerCardDeath(timestamp = this._now()) {
      if (this._quitting || !this.isPetInteractive() || !this._petVisible) return false;
      if (this._state === 'dragging' || this._state === 'spared' || this._state === 'hidden') return false;
      const ts = Number.isFinite(timestamp) ? timestamp : this._now();
      this._clearSkillRuntime();
      this._startDefeated(ts, { fromCard: true });
      return true;
    }

    /**
     * 痛哭脸帧级覆写（不因非 idle 态切招而清除，供全部受伤/自残/炸飞/#4 逃窜复用）。
     */
    triggerHurtExpression(durationMs = 1800) {
      if (this._quitting || !this._petVisible || !this.isPetInteractive()) return false;
      const safeDur = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 1800;
      this._hurtFaceOverride = {
        id: 'hurt_cry',
        elapsedMs: 0,
        durationMs: safeDur,
        flipX: false,
      };
      if (this._state === 'idle') {
        this._microExpression = {
          id: 'hurt_cry',
          elapsedMs: 0,
          durationMs: safeDur,
          flipX: false,
        };
      }
      return true;
    }

    /**
     * 塔罗牌衍生微表情演出（仅改变视觉表现，不发射 pet:idle_action、绝不触发动作掉落）。
     */
    triggerCardExpression(actionId, durationMs = 2000) {
      if (actionId === 'hurt_cry') {
        return this.triggerHurtExpression(durationMs);
      }
      if (this._quitting || !this.isPetInteractive() || this._state !== 'idle') return false;
      const safeId =
        typeof actionId === 'string' && MICRO_EXPRESSION_IDS.includes(actionId)
          ? actionId
          : 'sleepy_chill';
      this._microExpression = {
        id: safeId,
        elapsedMs: 0,
        durationMs: Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 2000,
        flipX: this._rand01() < 0.5,
      };
      return true;
    }

    /**
     * 卡牌巡演切牌 / 清场复原接口：
     *   - 安全中止正在进行的卡牌招式、卡牌死神亡语或微表情并恢复 idle 可见态；
     *   - 绝不干扰 spared（溜溜笛收起）、dragging（用户主动拖拽）或 quitting 退出态。
     */
    resetCardTransientState(timestamp = this._now()) {
      if (this._quitting || this._state === 'spared' || this._state === 'dragging') {
        return false;
      }
      const ts = Number.isFinite(timestamp) ? timestamp : this._now();
      this._microExpression = null;
      this._hurtFaceOverride = null;
      this._introDescendActive = false;
      this._petVisible = true;
      this._extraLiftPx = 0;
      this._facingFlipX = false;
      this._clearSkillRuntime();
      if (this._state !== 'idle') {
        this._setAnimation('Idle', 0);
        this._transition('idle', ts, { fromCardReset: true });
      } else {
        this._setAnimation('Idle', 0);
      }
      return true;
    }

    /**
     * 药丸衍生的安全招式演出（带 fromPill: true 标记，绝不掉落普通硬币、绝不二次进入全局掉落轮盘）。
     */
    triggerPillSkill(skill, options = null, timestamp = this._now()) {
      if (!this._skillsEnabled || !this.isPetInteractive() || !this._petVisible) return false;
      if (this._state !== 'idle' && this._state !== 'happy') return false;
      const ts = Number.isFinite(timestamp) ? timestamp : this._now();
      const opts = options && typeof options === 'object' ? options : {};
      this._clearSkillRuntime();
      if (skill === 'slam') {
        this._startSlam(ts, { fromPill: true });
        return true;
      }
      if (skill === 'spin') {
        this._startSpin(null, ts, { fromPill: true });
        return true;
      }
      if (skill === 'bounce') {
        this._startBounce(null, ts, {
          durationMs: Number.isFinite(opts.durationMs) && opts.durationMs > 0 ? opts.durationMs : 1800,
          fastStart: true,
          fromPill: true,
          forceHurtFace: Boolean(opts.forceHurtFace),
        });
        return true;
      }
      return false;
    }

    /**
     * 药丸衍生微表情演出（仅改变视觉表现，不发射 pet:idle_action、绝不触发动作掉落）。
     */
    triggerPillExpression(actionId, durationMs = 2200) {
      return this.triggerCardExpression(actionId, durationMs);
    }

    /**
     * 通用衍生微表情演出（如金硬币连弹彩蛋）：仅在糖梅可见、未收起且处于 idle 态时展示，
     * 严禁发射 pet:idle_action、严禁触发任何额外掉落、严禁打断拖拽或正在执行的技能动作。
     */
    triggerDerivedExpression(actionId = 'happy_giggle', durationMs = 1800) {
      if (actionId === 'hurt_cry') {
        return this.triggerHurtExpression(durationMs);
      }
      if (this._quitting || !this._petVisible || !this.isPetInteractive() || this._state !== 'idle') {
        return false;
      }
      const safeId =
        typeof actionId === 'string' && MICRO_EXPRESSION_IDS.includes(actionId)
          ? actionId
          : 'happy_giggle';
      this._microExpression = {
        id: safeId,
        elapsedMs: 0,
        durationMs: Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 1800,
        flipX: this._rand01() < 0.5,
      };
      return true;
    }

    _startPomodoroAlert(timestamp) {
      this._pendingPomodoroAlert = false;
      this._clearSkillRuntime();
      this._startBounce(null, timestamp, {
        durationMs: this._pomodoroAlert.alert_bounce_ms,
        followUpSlam: this._pomodoroAlert.alert_follow_slam,
        fastStart: true,
        isReminder: true,
      });
    }

    _startSpareLeave(timestamp, quitAfterLeave) {
      const durationTicks = this._getAnimDurationTicks('Leave');
      const launchFrame = this._getShootFrame('Leave', 24);

      this._introDescendActive = false;
      this._petVisible = true;
      this._extraLiftPx = 0;
      this._facingFlipX = false;
      this._skillRuntime = {
        kind: 'spared',
        subPhase: 'leaving',
        durationTicks,
        launchFrame,
        liftVelocityPxS: 0,
        quitAfterLeave: Boolean(quitAfterLeave),
      };

      this._setAnimation('Leave', 0);
      this._emitAudio('bye', timestamp);
      this._transition('spared', timestamp);
    }

    _startFluteSummon(timestamp) {
      const durationTicks = this._getAnimDurationTicks('Descend');

      this._introDescendActive = false;
      this._petVisible = true;
      this._extraLiftPx = 0;
      this._facingFlipX = false;
      this._skillRuntime = {
        kind: 'spared',
        subPhase: 'summoning',
        durationTicks,
      };

      this._setAnimation('Descend', 0);
      this._emitAudio('flute', timestamp);
      this._transition('spared', timestamp);
    }

    _startDefeated(timestamp, overrides = null) {
      const fromCard = Boolean(overrides && overrides.fromCard === true);
      const durationTicks = this._getAnimDurationTicks('Death');
      const burstFrame = this._getTriggerFrame('Death', 1, 10);
      const explodeFrame = this._getTriggerFrame('Death', 0, 51);

      this._introDescendActive = false;
      this._petVisible = true;
      this._extraLiftPx = 0;
      this._facingFlipX = false;
      this._skillRuntime = {
        kind: 'hidden',
        subPhase: 'dying', // 'dying' -> 'respawning' -> 'reviving'
        fromCard,
        durationTicks,
        burstFrame,
        explodeFrame,
        burstFired: false,
        explodeFired: false,
        soyEggStreamActive: false,
        soyEggElapsedMs: 0,
        soyEggCarryMs: 0,
        soyEggDurationMs: 320,
        soyEggIntervalMs: 20,
        soyEggTargetCount: Math.max(36, Math.round(this._egg.burst_bullet_count * 2.4)),
        soyEggEmittedCount: 0,
        soyEggPulseIndex: 0,
        respawnElapsedMs: 0,
        respawnDelayMs: this._egg.revive_delay_ms,
        reviveDurationTicks: this._getAnimDurationTicks('Descend'),
      };

      this._setAnimation('Death', 0);
      this._transition('hidden', timestamp, fromCard ? { fromCard: true } : null);
      // 原版两段式死亡音效第 1 段：@0 拍扁趴地瞬间立即播放 death burst small（defeat_splat）
      this._emitAudio('defeat_splat', timestamp);
    }

    // ======================== 弹幕、血泊与烟雾发射 ========================

    _emitSlamSoyPulse(runtime, timestamp) {
      if (!this._onSpawnBullet) return;
      const cfg = this._skills.slam;
      const ground = this._safeGroundPoint();
      const colorTheme = this._getTearTheme();
      const remaining = runtime.soyTargetCount - runtime.soyEmittedCount;
      if (remaining <= 0) return;

      const desired = runtime.soyPulseIndex % 2 === 0 ? 3 : 2;
      const emitNow = Math.min(remaining, desired);
      const ringCount = cfg.rings.length;

      for (let i = 0; i < emitNow; i += 1) {
        const ring = cfg.rings[(runtime.soyEmittedCount + i) % ringCount];
        const jitterRad = ((this._rand01() * 2 - 1) * 10 * Math.PI) / 180;
        const theta =
          runtime.soyBaseAngle +
          (i * Math.PI * 2) / emitNow +
          runtime.soyPulseIndex * 0.43 +
          jitterRad;
        this._onSpawnBullet({
          type: 'tear',
          x: ground.x,
          y: ground.y,
          vx: Math.cos(theta) * ring.speed_px_s,
          vy: Math.sin(theta) * ring.speed_px_s,
          z: ring.launch_z_px,
          vz: ring.vz_px_s,
          gravity: ring.gravity_px_s2,
          angularVelRad: 0,
          angularDecay: 0,
          radius: cfg.bullet_radius_px,
          tearAnim: cfg.tear_anim,
          color: ring.color,
          colorTheme,
          source: 'slam',
          timestamp,
        });
      }

      runtime.soyEmittedCount += emitNow;
      runtime.soyPulseIndex += 1;
    }

    _emitSlamImpact(timestamp, runtime = null) {
      const cfg = this._skills.slam;
      const ground = this._safeGroundPoint();
      const colorTheme = this._getTearTheme();

      this._emitAudio('slam', timestamp);
      if (this._onSlamImpact) {
        this._onSlamImpact({ x: ground.x, y: ground.y, timestamp });
      }
      if (this._eventBus && typeof this._eventBus.emit === 'function') {
        this._eventBus.emit('pet:slam_impact', { x: ground.x, y: ground.y, timestamp });
      }

      if (
        this._onSpawnCoin &&
        !(runtime && (runtime.fromCard || runtime.fromPill || runtime.fromChest || runtime.isReminder || runtime.isBombKnockback))
      ) {
        this._onSpawnCoin({
          source: 'slam',
          originX: ground.x,
          originY: ground.y,
          allowHighTier: false,
          timestamp,
        });
      }

      if (cfg.water_stain && this._onSpawnStain) {
        const variantIdx = 1 + Math.floor(this._rand01() * 6);
        this._onSpawnStain({
          x: ground.x,
          y: ground.y,
          animName: `BigBlood0${variantIdx}`,
          color: '#a20a0c',
          colorTheme,
        });
      }

      if (!this._onSpawnBullet) return;

      // #330 豆奶：命中瞬间启动约 480ms 的超高速连发环形喷射（约 52 颗小泪，替代单帧 22 颗大泪）
      if (this.isSoyMilkActive() && runtime) {
        runtime.soyStreamActive = true;
        runtime.soyElapsedMs = 0;
        runtime.soyCarryMs = 0;
        runtime.soyEmittedCount = 0;
        runtime.soyPulseIndex = 0;
        runtime.soyBaseAngle = this._rand01() * Math.PI * 2;
        this._emitSlamSoyPulse(runtime, timestamp);
        return;
      }

      for (let rIdx = 0; rIdx < cfg.rings.length; rIdx += 1) {
        const ring = cfg.rings[rIdx];
        const angleOffset = rIdx % 2 === 1 ? Math.PI / ring.count : 0;
        for (let i = 0; i < ring.count; i += 1) {
          const theta = angleOffset + (i * Math.PI * 2) / ring.count;
          this._onSpawnBullet({
            type: 'tear',
            x: ground.x,
            y: ground.y,
            vx: Math.cos(theta) * ring.speed_px_s,
            vy: Math.sin(theta) * ring.speed_px_s,
            z: ring.launch_z_px,
            vz: ring.vz_px_s,
            gravity: ring.gravity_px_s2,
            angularVelRad: 0,
            angularDecay: 0,
            radius: cfg.bullet_radius_px,
            tearAnim: cfg.tear_anim,
            color: ring.color,
            colorTheme,
            source: 'slam',
            timestamp,
          });
        }
      }
    }

    _emitEggSoyPulse(runtime, timestamp) {
      if (!this._onSpawnBullet) return;
      const remaining = runtime.soyEggTargetCount - runtime.soyEggEmittedCount;
      if (remaining <= 0) return;

      const ground = this._safeGroundPoint();
      const colorTheme = this._getTearTheme();
      const emitNow = Math.min(remaining, runtime.soyEggPulseIndex % 2 === 0 ? 3 : 2);
      for (let i = 0; i < emitNow; i += 1) {
        const theta =
          (i * Math.PI * 2) / emitNow +
          runtime.soyEggPulseIndex * 0.51 +
          ((this._rand01() * 2 - 1) * 10 * Math.PI) / 180;
        const speedScale = (runtime.soyEggEmittedCount + i) % 2 === 0 ? 1 : 0.76;
        const speed = this._egg.burst_speed_px_s * speedScale;
        this._onSpawnBullet({
          type: 'tear',
          x: ground.x,
          y: ground.y,
          vx: Math.cos(theta) * speed,
          vy: Math.sin(theta) * speed,
          z: 24,
          vz: i % 2 === 0 ? 78 : 42,
          gravity: 190,
          angularVelRad: 0,
          angularDecay: 0,
          radius: this._egg.burst_radius_px,
          tearAnim: this._egg.burst_tear_anim,
          color: '#df1f38',
          colorTheme,
          source: 'egg',
          timestamp,
        });
      }
      runtime.soyEggEmittedCount += emitNow;
      runtime.soyEggPulseIndex += 1;
    }

    _emitEggDeathBurst(timestamp, runtime = null) {
      const ground = this._safeGroundPoint();
      const colorTheme = this._getTearTheme();

      if (this._onSpawnStain) {
        const variantIdx = 1 + Math.floor(this._rand01() * 6);
        this._onSpawnStain({
          x: ground.x,
          y: ground.y,
          animName: `BigBlood0${variantIdx}`,
          color: '#a20a0c',
          colorTheme,
        });
      }

      if (!this._onSpawnBullet) return;

      if (this.isSoyMilkActive() && runtime) {
        runtime.soyEggStreamActive = true;
        runtime.soyEggElapsedMs = 0;
        runtime.soyEggCarryMs = 0;
        runtime.soyEggEmittedCount = 0;
        runtime.soyEggPulseIndex = 0;
        this._emitEggSoyPulse(runtime, timestamp);
        return;
      }

      const count = this._egg.burst_bullet_count;
      for (let i = 0; i < count; i += 1) {
        const theta = (i * Math.PI * 2) / count;
        const speedScale = i % 2 === 0 ? 1 : 0.72;
        const speed = this._egg.burst_speed_px_s * speedScale;
        this._onSpawnBullet({
          type: 'tear',
          x: ground.x,
          y: ground.y,
          vx: Math.cos(theta) * speed,
          vy: Math.sin(theta) * speed,
          z: 24,
          vz: i % 2 === 0 ? 78 : 42,
          gravity: 190,
          angularVelRad: 0,
          angularDecay: 0,
          radius: this._egg.burst_radius_px,
          tearAnim: this._egg.burst_tear_anim,
          color: '#df1f38',
          colorTheme,
          source: 'egg',
          timestamp,
        });
      }
    }

    _emitSpinBullet(angleDeg, petX, petY, timestamp) {
      if (!this._onSpawnBullet) return;
      const cfg = this._skills.spin;
      const ground = this._safeGroundPoint({ x: petX, y: petY });
      const rad = (angleDeg * Math.PI) / 180;

      this._onSpawnBullet({
        type: 'tear',
        x: ground.x,
        y: ground.y,
        vx: Math.cos(rad) * cfg.bullet_speed_px_s,
        vy: Math.sin(rad) * cfg.bullet_speed_px_s,
        z: cfg.launch_z_px,
        vz: cfg.vz_px_s,
        gravity: cfg.gravity_px_s2,
        angularVelRad: 0,
        angularDecay: 0,
        radius: cfg.bullet_radius_px,
        tearAnim: cfg.tear_anim,
        color: cfg.color,
        colorTheme: this._getTearTheme(),
        source: 'spin',
        timestamp,
      });
    }

    _emitBounceSpray(anchorX, anchorY, vx, vy, timestamp) {
      if (!this._onSpawnBullet) return;
      const cfg = this._skills.bounce;
      const ground = this._safeGroundPoint({ x: anchorX, y: anchorY });
      const backAngle = Math.atan2(-vy, -vx);
      const coneRad = (cfg.spray_cone_deg * Math.PI) / 180;
      const jitterAngle = (this._rand01() - 0.5) * coneRad;
      const angle = backAngle + jitterAngle;

      const tierCount = cfg.spray_radius_scales.length;
      const tierIdx = Math.min(tierCount - 1, Math.floor(this._rand01() * tierCount));
      const baseRadius = this._skills.slam.bullet_radius_px;
      const radius = Math.round(baseRadius * cfg.spray_radius_scales[tierIdx] * 10) / 10;
      const tearAnim =
        cfg.spray_tear_anims[Math.min(tierIdx, cfg.spray_tear_anims.length - 1)] || 'RegularTear7';

      const speedFactor = 1 + (this._rand01() * 2 - 1) * cfg.spray_speed_jitter_ratio;
      const speed = cfg.spray_speed_px_s * speedFactor;

      const launchZ =
        cfg.spray_z_range_px[0] + this._rand01() * (cfg.spray_z_range_px[1] - cfg.spray_z_range_px[0]);
      const launchVz =
        cfg.spray_vz_range_px_s[0] + this._rand01() * (cfg.spray_vz_range_px_s[1] - cfg.spray_vz_range_px_s[0]);

      this._onSpawnBullet({
        type: 'tear',
        x: ground.x,
        y: ground.y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        z: launchZ,
        vz: launchVz,
        gravity: cfg.spray_gravity_px_s2,
        angularVelRad: 0,
        angularDecay: 0,
        radius,
        tearAnim,
        color: cfg.color,
        colorTheme: this._getTearTheme(),
        source: 'bounce',
        timestamp,
      });
    }

    // ======================== 逐帧时间轴与物理推进 ========================

    update(dtMs, now = this._now()) {
      if (!Number.isFinite(dtMs) || dtMs <= 0) return;

      const safeDtMs = Math.min(MAX_STEP_DT_MS, dtMs);
      const dtSec = safeDtMs / 1000;
      const fps = this._getFps();
      const tickDelta = dtSec * fps;

      this._wingPhase = (this._wingPhase + dtSec * 22) % (Math.PI * 2);
      this._limbPhase = (this._limbPhase + dtSec * 7) % (Math.PI * 2);

      if (this._hurtFaceOverride) {
        this._hurtFaceOverride.elapsedMs += safeDtMs;
        if (this._hurtFaceOverride.elapsedMs >= this._hurtFaceOverride.durationMs) {
          this._hurtFaceOverride = null;
        }
      }

      if (!this._skillRuntime) {
        if (this._introDescendActive && this._state === 'idle') {
          const descendTicks = this._getAnimDurationTicks('Descend');
          this._animName = 'Descend';
          this._animTick += tickDelta;
          if (this._animTick >= descendTicks) {
            this._introDescendActive = false;
            this._setAnimation('Idle', 0);
          }
          return;
        }

        const idleTicks = this._getAnimDurationTicks('Idle');
        this._animName = 'Idle';
        this._animTick = (this._animTick + tickDelta) % idleTicks;

        // 拖拽期间保持随机喂食表情动作循环展示，不被静态待机帧覆盖
        if (this._state === 'dragging' && !this._quitting) {
          if (this._microExpression) {
            this._clearMicroExpression();
          }
          if (this._dragExpression) {
            const cycleMs = Math.max(1, this._dragExpression.durationMs || this._idleActions.feed_happy_duration_ms);
            this._dragExpression.elapsedMs = (this._dragExpression.elapsedMs + safeDtMs) % cycleMs;
          }
          return;
        }

        if (this._dragExpression) {
          this._clearDragExpression();
        }

        // IDLE 随机微表情子层推进（仅纯粹 idle 态生效，0ms 可打断）
        if (this._state === 'idle' && !this._quitting) {
          if (this._microExpression) {
            this._microExpression.elapsedMs += safeDtMs;
            if (this._microExpression.elapsedMs >= this._microExpression.durationMs) {
              this._clearMicroExpression();
            }
          } else {
            this._microCooldownMs -= safeDtMs;
            if (this._microCooldownMs <= 0) {
              const actionId = this._pickIdleActionId(this._lastIdleActionId, { applyStatusBias: true });
              this._lastIdleActionId = actionId;
              const durationMs =
                this._idleActions.duration_min_ms +
                this._rand01() * (this._idleActions.duration_max_ms - this._idleActions.duration_min_ms);
              this._microExpression = {
                id: actionId,
                elapsedMs: 0,
                durationMs,
                flipX: this._rand01() < 0.5,
              };
              this._eventBus.emit('pet:idle_action', {
                actionId,
                durationMs,
                timestamp: now,
              });
            }
          }
        } else if (this._microExpression) {
          this._clearMicroExpression();
        }
        return;
      }

      const runtime = this._skillRuntime;
      if (runtime.kind === 'happy') {
        this._updateHappy(runtime, safeDtMs, tickDelta, now);
      } else if (runtime.kind === 'slam') {
        this._updateSlam(runtime, safeDtMs, tickDelta, now);
      } else if (runtime.kind === 'spin') {
        this._updateSpin(runtime, safeDtMs, tickDelta, now);
      } else if (runtime.kind === 'bounce') {
        this._updateBounce(runtime, safeDtMs, tickDelta, now);
      } else if (runtime.kind === 'spared') {
        this._updateSpared(runtime, safeDtMs, tickDelta, now);
      } else if (runtime.kind === 'hidden') {
        this._updateHidden(runtime, safeDtMs, tickDelta, now);
      }
    }

    _updateHappy(runtime, dtMs, tickDelta, now) {
      runtime.elapsedMs += dtMs;
      const idleTicks = this._getAnimDurationTicks('Idle');
      this._animName = 'Idle';
      this._animTick = (this._animTick + tickDelta) % idleTicks;
      this._extraLiftPx = 0;

      if (runtime.elapsedMs >= runtime.durationMs) {
        this._clearSkillRuntime();
        this._transition('idle', now);
      }
    }

    _updateSlam(runtime, dtMs, tickDelta, now) {
      const prevTick = this._animTick;
      const nextTick = prevTick + tickDelta;
      this._animTick = nextTick;

      if (!runtime.shotFired && nextTick >= runtime.shootFrame) {
        runtime.shotFired = true;
        this._emitSlamImpact(now, runtime);
      } else if (runtime.soyStreamActive) {
        runtime.soyElapsedMs += dtMs;
        runtime.soyCarryMs += dtMs;
        while (
          runtime.soyCarryMs >= runtime.soyIntervalMs &&
          runtime.soyEmittedCount < runtime.soyTargetCount &&
          runtime.soyElapsedMs <= runtime.soyDurationMs + runtime.soyIntervalMs
        ) {
          runtime.soyCarryMs -= runtime.soyIntervalMs;
          this._emitSlamSoyPulse(runtime, now);
        }
        if (runtime.soyElapsedMs >= runtime.soyDurationMs || runtime.soyEmittedCount >= runtime.soyTargetCount) {
          runtime.soyStreamActive = false;
        }
      }

      if (nextTick >= runtime.durationTicks) {
        this._clearSkillRuntime();
        this._transition('idle', now);
      }
    }

    _updateSpin(runtime, dtMs, tickDelta, now) {
      const prevTick = this._animTick;
      const nextTick = prevTick + tickDelta;
      this._animTick = nextTick;

      const bounds = this._getClampedBounds();
      const glideSpan = Math.max(1e-6, runtime.glideEndFrame - runtime.glideStartFrame);
      const rawT = (nextTick - runtime.glideStartFrame) / glideSpan;
      const t = Math.min(1, Math.max(0, rawT));
      const oneMinusT = 1 - t;
      const ease = 1 - oneMinusT * oneMinusT * oneMinusT;

      const nextX = Math.min(bounds.maxX, Math.max(bounds.minX, runtime.startX + runtime.glideDx * ease));
      const nextY = Math.min(bounds.maxY, Math.max(bounds.minY, runtime.startY + runtime.glideDy * ease));
      runtime.currentX = nextX;
      runtime.currentY = nextY;

      if (this._onPositionChange) {
        this._onPositionChange({ x: nextX, y: nextY });
      }

      if (!runtime.emitStarted && nextTick >= runtime.shootFrame) {
        runtime.emitStarted = true;
        runtime.emitCarryMs = 0;
        this._emitAudio('spin', now);
        if (
          this._onSpawnCoin &&
          !runtime.fromCard &&
          !runtime.fromPill &&
          !runtime.fromChest &&
          !runtime.isReminder &&
          !runtime.isBombKnockback
        ) {
          const ground = this._safeGroundPoint({ x: runtime.currentX, y: runtime.currentY });
          this._onSpawnCoin({
            source: 'spin',
            originX: ground.x,
            originY: ground.y,
            allowHighTier: false,
            timestamp: now,
          });
        }
        this._emitSpinBullet(runtime.startAngleDeg, runtime.currentX, runtime.currentY, now);
        runtime.emittedCount = 1;
      } else if (runtime.emitStarted && runtime.emittedCount < runtime.bulletCount) {
        runtime.emitCarryMs += dtMs;
        while (runtime.emitCarryMs >= runtime.emitStepMs && runtime.emittedCount < runtime.bulletCount) {
          runtime.emitCarryMs -= runtime.emitStepMs;
          const angleDeg =
            (runtime.startAngleDeg +
              runtime.spinDir * ((runtime.emittedCount * 360) / runtime.bulletCount) +
              360) %
            360;
          this._emitSpinBullet(angleDeg, runtime.currentX, runtime.currentY, now);
          runtime.emittedCount += 1;
        }
      }

      if (nextTick >= runtime.durationTicks) {
        const finalX = runtime.currentX;
        const finalY = runtime.currentY;
        this._clearSkillRuntime();
        if (this._onPositionChange) {
          this._onPositionChange({ x: finalX, y: finalY });
        }
        this._transition('idle', now);
      }
    }

    _advanceBounceFlight(runtime, dtMs, now) {
      const cfg = this._skills.bounce;
      const dtSec = dtMs / 1000;
      runtime.flightElapsedMs += dtMs;
      runtime.sprayCarryMs += dtMs;
      runtime.sfxCarryMs += dtMs;

      const bounds = this._getClampedBounds();

      let nextX = runtime.x + runtime.vx * dtSec;
      let nextY = runtime.y + runtime.vy * dtSec;
      let bounced = false;

      if (cfg.wall_bounce) {
        if (nextX <= bounds.minX) {
          nextX = bounds.minX;
          runtime.vx = Math.abs(runtime.vx);
          bounced = true;
        } else if (nextX >= bounds.maxX) {
          nextX = bounds.maxX;
          runtime.vx = -Math.abs(runtime.vx);
          bounced = true;
        }

        if (nextY <= bounds.minY) {
          nextY = bounds.minY;
          runtime.vy = Math.abs(runtime.vy);
          bounced = true;
        } else if (nextY >= bounds.maxY) {
          nextY = bounds.maxY;
          runtime.vy = -Math.abs(runtime.vy);
          bounced = true;
        }
      } else {
        nextX = Math.min(bounds.maxX, Math.max(bounds.minX, nextX));
        nextY = Math.min(bounds.maxY, Math.max(bounds.minY, nextY));
      }

      runtime.x = nextX;
      runtime.y = nextY;
      this._facingFlipX = runtime.vx < 0;
      this._movingUp = runtime.vy < 0;

      if (this._onPositionChange) {
        this._onPositionChange({ x: runtime.x, y: runtime.y });
      }

      const sprayIntervalMs = this.isSoyMilkActive()
        ? Math.max(16, Math.min(18, Math.round(cfg.spray_interval_ms / 3)))
        : cfg.spray_interval_ms;

      while (runtime.sprayCarryMs >= sprayIntervalMs && runtime.flightElapsedMs < runtime.durationMs) {
        runtime.sprayCarryMs -= sprayIntervalMs;
        this._emitBounceSpray(runtime.x, runtime.y, runtime.vx, runtime.vy, now);
      }
      if (bounced && runtime.flightElapsedMs < runtime.durationMs) {
        this._emitBounceSpray(runtime.x, runtime.y, runtime.vx, runtime.vy, now);
        // 台球反弹第 1 次撞墙触发高面额判定（单次反弹严格上限 1 枚，贯彻单动作最多 1 掉落）
        if (
          this._onSpawnCoin &&
          runtime.coinDropsCount === 0 &&
          !runtime.isBombKnockback &&
          !runtime.fromCard &&
          !runtime.fromPill &&
          !runtime.fromChest &&
          !runtime.isReminder
        ) {
          runtime.coinDropsCount += 1;
          const ground = this._safeGroundPoint({ x: runtime.x, y: runtime.y });
          this._onSpawnCoin({
            source: 'bounce_wall',
            originX: ground.x,
            originY: ground.y,
            allowHighTier: true,
            timestamp: now,
          });
        }
      }

      if (runtime.sfxCarryMs >= BOUNCE_SFX_INTERVAL_MS && runtime.flightElapsedMs < runtime.durationMs) {
        runtime.sfxCarryMs %= BOUNCE_SFX_INTERVAL_MS;
        this._emitAudio('bounce', now);
      }
    }

    _enterBounceEnding(runtime, now = this._now()) {
      runtime.subPhase = 'ending';
      runtime.vx = 0;
      runtime.vy = 0;
      if (this._onPositionChange) {
        this._onPositionChange({ x: runtime.x, y: runtime.y });
      }
      // 台球反弹收尾仅在尚未掉落过硬币时兜底触发 1 次高面额判定，单次反弹严格上限 1 枚
      if (
        this._onSpawnCoin &&
        runtime.launched &&
        runtime.coinDropsCount < 1 &&
        !runtime.isBombKnockback &&
        !runtime.fromCard &&
        !runtime.fromPill &&
        !runtime.fromChest &&
        !runtime.isReminder
      ) {
        runtime.coinDropsCount += 1;
        const ground = this._safeGroundPoint({ x: runtime.x, y: runtime.y });
        this._onSpawnCoin({
          source: 'bounce_end',
          originX: ground.x,
          originY: ground.y,
          allowHighTier: true,
          timestamp: now,
        });
      }
      this._setAnimation(this._skills.bounce.anm2_end, 0);
    }

    _updateBounce(runtime, dtMs, tickDelta, now) {
      const cfg = this._skills.bounce;

      if (runtime.subPhase === 'windup') {
        const nextTick = this._animTick + tickDelta;
        this._animTick = nextTick;

        if (!runtime.launched && nextTick >= runtime.shootFrame) {
          runtime.launched = true;
          runtime.sprayCarryMs = this.isSoyMilkActive()
            ? Math.max(16, Math.min(18, Math.round(cfg.spray_interval_ms / 3)))
            : cfg.spray_interval_ms;
          runtime.sfxCarryMs = 0;
          this._emitAudio('bounce', now);
        }

        if (runtime.launched) {
          this._advanceBounceFlight(runtime, dtMs, now);
        }

        if (nextTick >= runtime.windupDurationTicks) {
          runtime.subPhase = 'flight';
          const loopAnim = runtime.vy < 0 ? cfg.anm2_loop_back : cfg.anm2_loop_front;
          this._setAnimation(loopAnim, 0);
        }
        return;
      }

      if (runtime.subPhase === 'flight') {
        this._advanceBounceFlight(runtime, dtMs, now);

        const desiredLoop = runtime.vy < 0 ? cfg.anm2_loop_back : cfg.anm2_loop_front;
        const loopTicks = this._getAnimDurationTicks(desiredLoop);
        if (this._animName !== desiredLoop) {
          this._animName = desiredLoop;
          this._animTick = this._animTick % loopTicks;
        } else {
          this._animTick = (this._animTick + tickDelta) % loopTicks;
        }

        if (runtime.flightElapsedMs >= runtime.durationMs) {
          this._enterBounceEnding(runtime, now);
        }
        return;
      }

      const nextTick = this._animTick + tickDelta;
      this._animTick = nextTick;
      if (nextTick >= runtime.endDurationTicks) {
        const finalX = runtime.x;
        const finalY = runtime.y;
        const shouldFollowSlam = Boolean(runtime.followUpSlam);
        const wasReminder = Boolean(runtime.isReminder);
        this._clearSkillRuntime();
        if (this._onPositionChange) {
          this._onPositionChange({ x: finalX, y: finalY });
        }
        if (shouldFollowSlam) {
          this._startSlam(now, { isReminder: wasReminder });
        } else {
          this._transition('idle', now);
        }
      }
    }

    _updateSpared(runtime, dtMs, tickDelta, now) {
      if (runtime.subPhase === 'leaving') {
        const nextTick = this._animTick + tickDelta;
        this._animTick = nextTick;

        // 第 24 帧起飞后叠加向上加速位移，保证无论位于屏幕哪个高度都能干脆飞出顶部
        if (nextTick >= runtime.launchFrame) {
          const dtSec = dtMs / 1000;
          runtime.liftVelocityPxS += this._fluteMotion.leave_lift_accel_px_s2 * dtSec;
          this._extraLiftPx += runtime.liftVelocityPxS * dtSec;
        }

        if (nextTick >= runtime.durationTicks) {
          if (runtime.quitAfterLeave) {
            runtime.subPhase = 'quitted';
            this._petVisible = false;
            this._extraLiftPx = 0;
            if (this._onQuitReady) this._onQuitReady();
            return;
          }
          runtime.subPhase = 'flute';
          this._petVisible = false;
          this._extraLiftPx = 0;
          this._eventBus.emit('pet:hide', { reason: 'spared', timestamp: now });
        }
        return;
      }

      if (runtime.subPhase === 'flute' || runtime.subPhase === 'quitted') {
        this._petVisible = false;
        return;
      }

      // subPhase === 'summoning'：播放 37 帧 Descend 降落回原位
      if (runtime.subPhase === 'summoning') {
        const nextTick = this._animTick + tickDelta;
        this._animTick = nextTick;
        if (nextTick >= runtime.durationTicks) {
          const triggerPomo = this._pendingPomodoroAlert;
          this._clearSkillRuntime();
          this._transition('idle', now);
          if (triggerPomo) {
            this._startPomodoroAlert(now);
          }
        }
      }
    }

    _tickSoyEggStream(runtime, dtMs, now) {
      if (!runtime || !runtime.soyEggStreamActive) return;
      runtime.soyEggElapsedMs += dtMs;
      runtime.soyEggCarryMs += dtMs;
      while (
        runtime.soyEggCarryMs >= runtime.soyEggIntervalMs &&
        runtime.soyEggEmittedCount < runtime.soyEggTargetCount &&
        runtime.soyEggElapsedMs <= runtime.soyEggDurationMs + runtime.soyEggIntervalMs
      ) {
        runtime.soyEggCarryMs -= runtime.soyEggIntervalMs;
        this._emitEggSoyPulse(runtime, now);
      }
      if (
        runtime.soyEggElapsedMs >= runtime.soyEggDurationMs ||
        runtime.soyEggEmittedCount >= runtime.soyEggTargetCount
      ) {
        runtime.soyEggStreamActive = false;
      }
    }

    _updateHidden(runtime, dtMs, tickDelta, now) {
      if (runtime.subPhase === 'dying') {
        const nextTick = this._animTick + tickDelta;
        this._animTick = nextTick;

        // @1..@50 纯哭脸拍扁抖动，严禁在 @10 提前爆红泪弹或提前播爆裂音；
        // @51（explodeFrame）：同一帧同步触发 defeat（双变体随机）+ 环形红泪弹 + 血泊 + 像素烟雾 + 隐藏本体
        if (!runtime.explodeFired && nextTick >= runtime.explodeFrame) {
          runtime.explodeFired = true;
          runtime.burstFired = true;
          this._emitAudio('defeat', now);
          this._emitEggDeathBurst(now, runtime);
          this._petVisible = false;
          if (this._onSpawnSmoke) {
            const center = this._safeAnchor();
            this._onSpawnSmoke({
              x: center.x,
              y: center.y,
              count: this._egg.smoke_particle_count,
              durationMs: this._egg.smoke_duration_ms,
            });
          }
        } else if (runtime.soyEggStreamActive) {
          this._tickSoyEggStream(runtime, dtMs, now);
        }

        if (nextTick >= runtime.durationTicks) {
          runtime.subPhase = 'respawning';
          runtime.respawnElapsedMs = 0;
          this._petVisible = false;
          this._eventBus.emit('pet:hide', { reason: 'defeated', timestamp: now });
        }
        return;
      }

      if (runtime.subPhase === 'respawning') {
        this._petVisible = false;
        if (runtime.soyEggStreamActive) {
          this._tickSoyEggStream(runtime, dtMs, now);
        }
        runtime.respawnElapsedMs += dtMs;
        if (runtime.respawnElapsedMs >= runtime.respawnDelayMs) {
          runtime.subPhase = 'reviving';
          this._petVisible = true;
          this._extraLiftPx = 0;
          this._setAnimation('Descend', 0);
          this._eventBus.emit('pet:revive', { timestamp: now });
        }
        return;
      }

      // subPhase === 'reviving'：播放 37 帧 Descend 满血降落复活
      if (runtime.subPhase === 'reviving') {
        const nextTick = this._animTick + tickDelta;
        this._animTick = nextTick;
        if (nextTick >= runtime.reviveDurationTicks) {
          const triggerPomo = this._pendingPomodoroAlert;
          this._clearSkillRuntime();
          this._transition('idle', now);
          if (triggerPomo) {
            this._startPomodoroAlert(now);
          }
        }
      }
    }

    // ======================== 刹停与显式中断 ========================

    brakeBounce(now = this._now()) {
      if (this._state !== 'bounce' || !this._skillRuntime || this._skillRuntime.kind !== 'bounce') {
        return false;
      }
      if (this._skillRuntime.subPhase === 'ending') return true;
      // 手动刹停时取消番茄钟连招的后续大坐
      this._skillRuntime.followUpSlam = false;
      this._enterBounceEnding(this._skillRuntime, now);
      return true;
    }

    interrupt(_reason = 'interrupt', now = this._now()) {
      if (this._quitting) return false;
      const hadSkill = this._skillRuntime !== null || this._introDescendActive;
      this._pendingPomodoroAlert = false;
      this._hurtFaceOverride = null;
      this._clearSkillRuntime();
      const transitioned = this._transition('idle', now);
      return hadSkill || transitioned;
    }

    /**
     * 整点/久坐轻提醒触发的原地轻快微动作（仅在 idle 可交互态生效，0ms 可打断，无额外音效或弹幕/掉币副作用）。
     */
    triggerReminderAction() {
      if (this._quitting || !this.isPetInteractive() || this._state !== 'idle') return false;
      const joyfulPool = ['happy_giggle', 'squint_smile', 'happy_tilt'];
      const idx = Math.min(joyfulPool.length - 1, Math.floor(this._rand01() * joyfulPool.length));
      this._microExpression = {
        id: joyfulPool[idx],
        elapsedMs: 0,
        durationMs: 1350,
        flipX: this._rand01() < 0.5,
      };
      return true;
    }

    // ======================== 只读查询 ========================

    getState() {
      return this._state;
    }

    getStateLabel() {
      if (this._state === 'hidden') {
        return this.getSubPhase() === 'dying' ? 'DEFEATED' : 'HIDDEN';
      }
      if (this._state === 'spared') {
        const sub = this.getSubPhase();
        if (sub === 'leaving') return 'LEAVING';
        if (sub === 'summoning') return 'SUMMONING';
        return 'SPARED';
      }
      return this._state.toUpperCase();
    }

    getSkillsConfig() {
      return this._skills;
    }

    getIdleActionsConfig() {
      return this._idleActions;
    }

    getIdleActionCooldownMs() {
      return this._microCooldownMs;
    }

    getHappyInfo() {
      if (this._skillRuntime && this._skillRuntime.kind === 'happy') {
        return {
          actionId: this._skillRuntime.actionId,
          animName: this._skillRuntime.animName,
          elapsedMs: this._skillRuntime.elapsedMs,
          durationMs: this._skillRuntime.durationMs,
          flipX: this._skillRuntime.flipX,
        };
      }
      return null;
    }

    getLastFeedHappyActionId() {
      return this._lastFeedHappyActionId;
    }

    getDragExpression() {
      if (this._state !== 'dragging' || !this._dragExpression) return null;
      return {
        id: this._dragExpression.id,
        elapsedMs: this._dragExpression.elapsedMs,
        durationMs: this._dragExpression.durationMs,
        flipX: this._dragExpression.flipX,
      };
    }

    getLastDragActionId() {
      return this._lastDragActionId;
    }

    getMicroExpression() {
      if (this._skillRuntime && this._skillRuntime.kind === 'happy') {
        return {
          id: this._skillRuntime.actionId,
          elapsedMs: this._skillRuntime.elapsedMs,
          durationMs: this._skillRuntime.durationMs,
          flipX: this._skillRuntime.flipX,
        };
      }
      if (!this._microExpression) return null;
      return {
        id: this._microExpression.id,
        elapsedMs: this._microExpression.elapsedMs,
        durationMs: this._microExpression.durationMs,
        flipX: this._microExpression.flipX,
      };
    }

    getHurtFaceOverride() {
      if (
        this._skillRuntime &&
        this._skillRuntime.kind === 'bounce' &&
        (this._skillRuntime.isBombKnockback || this._skillRuntime.forceHurtFace)
      ) {
        return {
          id: 'hurt_cry',
          elapsedMs: this._skillRuntime.flightElapsedMs || 0,
          durationMs: this._skillRuntime.durationMs || 1400,
          flipX: false,
        };
      }
      if (!this._hurtFaceOverride) return null;
      return {
        id: this._hurtFaceOverride.id,
        elapsedMs: this._hurtFaceOverride.elapsedMs,
        durationMs: this._hurtFaceOverride.durationMs,
        flipX: Boolean(this._hurtFaceOverride.flipX),
      };
    }

    getAnimationState() {
      // 拖拽喂食表情独立于 IDLE 静置微表情，仅在渲染态作为 microExpression 槽位驱动 Idle 裁切
      const dragExpression = this.getDragExpression();
      const faceOverride = this.getHurtFaceOverride();
      return {
        name: this._animName,
        tick: this._animTick,
        flipX: this._facingFlipX,
        movingUp: this._movingUp,
        visible: this._petVisible,
        extraLiftPx: this._extraLiftPx,
        wingPhase: this._wingPhase,
        limbPhase: this._limbPhase,
        microExpression: dragExpression || this.getMicroExpression(),
        faceOverride,
      };
    }

    getBounceInfo() {
      if (this._skillRuntime && this._skillRuntime.kind === 'bounce') {
        return {
          subPhase: this._skillRuntime.subPhase,
          vx: this._skillRuntime.vx,
          vy: this._skillRuntime.vy,
          animName: this._animName,
          flipX: this._facingFlipX,
          followUpSlam: this._skillRuntime.followUpSlam,
        };
      }
      return null;
    }

    getBounceVelocity() {
      if (this._skillRuntime && this._skillRuntime.kind === 'bounce') {
        return { vx: this._skillRuntime.vx, vy: this._skillRuntime.vy };
      }
      return null;
    }

    getSpinInfo() {
      if (this._skillRuntime && this._skillRuntime.kind === 'spin') {
        return {
          spinDir: this._skillRuntime.spinDir,
          facingFlipX: this._skillRuntime.facingFlipX,
          emittedCount: this._skillRuntime.emittedCount,
          dirX: this._skillRuntime.dirX,
          dirY: this._skillRuntime.dirY,
          glideDx: this._skillRuntime.glideDx,
          glideDy: this._skillRuntime.glideDy,
          glideDistance: Math.hypot(this._skillRuntime.glideDx, this._skillRuntime.glideDy),
          usedCenterFallback: this._skillRuntime.usedCenterFallback,
          wallDeflected: this._skillRuntime.wallDeflected,
        };
      }
      return null;
    }

    getLastGesture() {
      return this._lastGesture ? Object.assign({}, this._lastGesture) : null;
    }

    getActiveFeedback(now = this._now()) {
      if (!this._feedback) return null;
      if (!Number.isFinite(now) || now >= this._feedback.until) {
        this._feedback = null;
        return null;
      }
      const elapsed = Math.max(0, now - this._feedback.startedAt);
      const progress = Math.min(1, elapsed / FEEDBACK_DURATION_MS);
      return {
        label: this._feedback.label,
        color: this._feedback.color,
        progress,
      };
    }

    destroy() {
      this._clearSkillRuntime();
      for (const unsub of this._unsubscribers) {
        try {
          unsub();
        } catch (_error) {
          /* 忽略清理异常 */
        }
      }
      this._unsubscribers = [];
    }
  }

  return {
    PetStateMachine,
    DEFAULT_SKILLS_CONFIG,
    DEFAULT_EGG_CONFIG,
    DEFAULT_POMODORO_ALERT_CONFIG,
    DEFAULT_IDLE_ACTIONS_CONFIG,
    HAPPY_ANIM_CONFIG,
    normalizeSkillsConfig,
    normalizeEggConfig,
    normalizeIdleActionsConfig,
    FALLBACK_ANIM_TICKS,
    MAX_STEP_DT_MS,
    IDLE_ACTION_POOL_IDS,
    MICRO_EXPRESSION_IDS,
    MICRO_WAIT_MIN_MS,
    MICRO_WAIT_MAX_MS,
    MICRO_DURATION_MIN_MS,
    MICRO_DURATION_MAX_MS,
  };
});
