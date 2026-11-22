// GitHub Copilot 桌面端中文补丁 · 测试并发锁
// 作者：wusudewu
//
// selftest / functest 都驱动同一个应用页面，并发跑只会互相抢导航、产出时序假失败，
// 所以共用一把锁。锁带心跳与 TTL：测试被硬杀后锁文件不会永久挡住后续运行
// （只判进程存活不够——Windows 会复用 PID，别人的进程会让残留锁看起来仍然有效）。
//
// 接管陈旧锁时不是「读到过期就直接写」：两个进程可能同时判定过期，
// 所以写完等一拍回读，只有最后一个写入者继续跑。

import { readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";

const TTL_MS = 10 * 60 * 1000;
const HEARTBEAT_MS = 60 * 1000;
const TAKEOVER_SETTLE_MS = 150;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const holder = (lockPath) => {
    try {
        return Number(readFileSync(lockPath, "utf8").trim());
    } catch {
        return 0;
    }
};

const alive = (pid) => {
    if (!pid) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
};

const fresh = (lockPath) => {
    try {
        return Date.now() - statSync(lockPath).mtimeMs <= TTL_MS;
    } catch {
        return false;
    }
};

export async function acquireTestLock(lockPath, label) {
    try {
        writeFileSync(lockPath, String(process.pid), { flag: "wx" });
    } catch {
        const pid = holder(lockPath);
        if (alive(pid) && fresh(lockPath)) {
            console.error(`${label}已在运行（PID ${pid}），同一个应用页面不能并行驱动，等它结束再跑。`);
            process.exit(2);
        }
        writeFileSync(lockPath, String(process.pid));
        await sleep(TAKEOVER_SETTLE_MS);
        if (holder(lockPath) !== process.pid) {
            console.error(`${label}的锁正被另一个进程接管，稍等片刻再跑。`);
            process.exit(2);
        }
    }

    const beat = setInterval(() => {
        try {
            if (holder(lockPath) !== process.pid) return;
            const now = new Date();
            utimesSync(lockPath, now, now);
        } catch {
            // 锁被外部删掉时不再续期
        }
    }, HEARTBEAT_MS);
    beat.unref();

    process.on("exit", () => {
        clearInterval(beat);
        try {
            if (holder(lockPath) === process.pid) rmSync(lockPath, { force: true });
        } catch {
            // 忽略
        }
    });
}
