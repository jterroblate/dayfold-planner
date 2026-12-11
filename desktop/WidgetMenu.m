#import "WidgetMenu.h"

extern void DayfoldReloadWidgets(void);

@interface DayfoldWidgetMenu ()
@property(nonatomic, strong) NSURL *runtime, *support;
@property(nonatomic, strong) NSTask *lan, *cloudTask, *webTask;
@property(nonatomic, strong) NSTimer *timer;
@property(nonatomic, copy) NSString *pairingCode;
@property(nonatomic, copy) NSString *webOrigin;
@end

@implementation DayfoldWidgetMenu
- (instancetype)initWithRuntime:(NSURL *)runtime support:(NSURL *)support {
    if ((self = [super init])) { _runtime = runtime; _support = support; }
    return self;
}
- (NSTask *)task:(NSArray<NSString *> *)args {
    NSTask *task = NSTask.new;
    task.executableURL = [self.runtime URLByAppendingPathComponent:@"bin/node"];
    task.currentDirectoryURL = self.runtime;
    task.arguments = args;
    NSMutableDictionary *env = NSProcessInfo.processInfo.environment.mutableCopy;
    env[@"PLANNER_DATA_DIR"] = self.support.path;
    env[@"PLANNER_PARENT_PID"] = @(NSProcessInfo.processInfo.processIdentifier).stringValue;
    env[@"NODE_NO_WARNINGS"] = @"1";
    env[@"PORT"] = @"4173"; task.environment = env;
    return task;
}
- (NSModalResponse)prompt:(NSString *)heading body:(NSString *)body buttons:(NSArray<NSString *> *)buttons {
    NSAlert *alert = NSAlert.new;
    alert.messageText = heading; alert.informativeText = body;
    for (NSString *label in buttons) [alert addButtonWithTitle:label];
    [NSApp activateIgnoringOtherApps:YES]; return [alert runModal];
}
- (void)add:(NSString *)label action:(SEL)action to:(NSMenu *)menu {
    [menu addItemWithTitle:label action:action keyEquivalent:@""].target = self;
}
- (NSMenu *)menu {
    NSMenu *menu = [[NSMenu alloc] initWithTitle:@"小组件"];
    [self add:@"在 Mac 桌面添加…" action:@selector(macHelp:) to:menu];
    [self add:@"设置 iPhone 小组件…" action:@selector(phone:) to:menu];
    [self add:@"关闭 iCloud 小组件同步…" action:@selector(disable:) to:menu];
    [menu addItem:NSMenuItem.separatorItem];
    [self add:@"开启手机网页编辑…" action:@selector(phoneWeb:) to:menu];
    [self add:@"复制手机网页地址" action:@selector(copyPhoneURL:) to:menu];
    [self add:@"复制手机登录口令" action:@selector(copyPhonePassword:) to:menu];
    [self add:@"关闭手机网页编辑…" action:@selector(disablePhoneWeb:) to:menu];
    [menu addItem:NSMenuItem.separatorItem];
    [self add:@"原生 iPhone App 局域网配对…" action:@selector(nativePhone:) to:menu];
    [self add:@"停止局域网配对服务" action:@selector(endLAN:) to:menu];
    return menu;
}
- (void)macHelp:(id)sender {
    [self prompt:@"在 Mac 桌面添加小组件" body:@"按住 Control 键点按桌面空白处，选择「编辑小组件」，搜索「个人日程助手」。添加「今日安排」或「近期截止」。首次点按小组件时，请核对配对编号并允许显示日程。" buttons:@[@"好"]];
}
- (void)phone:(id)sender {
    NSModalResponse choice = [self prompt:@"在 iPhone 上添加日程小组件"
       body:@"在 iPhone 安装并打开 Scriptable，开启 iCloud Drive。选择要存入自己 iCloud 的摘要范围。今日模式同步当天的待办、未结束日程及最近截止。7 天模式另按日期同步任务标题、状态和日程时段，也包含已完成、取消和已结束的事项。今天、明天最多八个任务和八个时段，其余日期各四个。\n\n在 iPhone 添加 Scriptable 小组件并选择「时序日程」，参数 today 查看日期与任务，deadline 查看截止。"
       buttons:@[@"仅同步今日",@"同步 7 天（含今天）",@"取消"]];
    if (choice == NSAlertFirstButtonReturn) [self cloud:@"enable" interactive:YES];
    if (choice == NSAlertSecondButtonReturn) [self cloud:@"enable-week" interactive:YES];
}
- (void)disable:(id)sender {
    if ([self prompt:@"关闭 iPhone 小组件同步？" body:@"将停止发送日程摘要，并清理此助手创建的小组件文件。" buttons:@[@"关闭同步",@"取消"]] == NSAlertFirstButtonReturn) [self cloud:@"disable" interactive:YES];
}
- (void)cloud:(NSString *)action interactive:(BOOL)interactive {
    if (self.cloudTask.running) {
        if (interactive) [self prompt:@"正在同步" body:@"请稍后重试。" buttons:@[@"好"]];
        return;
    }
    NSTask *task = [self task:@[@"apple/scriptable/bridge.mjs",action]];
    NSPipe *details = [NSPipe pipe]; task.standardError = details; task.standardOutput = details;
    self.cloudTask = task;
    task.terminationHandler = ^(NSTask *finished) {
        NSData *bytes = [details.fileHandleForReading readDataToEndOfFile];
        NSString *detail = [[[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] ?: @"";
        dispatch_async(dispatch_get_main_queue(), ^{
            if (interactive) {
                if (finished.terminationStatus != 0) [self prompt:@"未完成同步设置" body:detail buttons:@[@"好"]];
                else [self prompt:[action isEqual:@"disable"] ? @"iPhone 同步状态" : @"iPhone 小组件同步" body:detail buttons:@[@"好"]];
            }
        });
    };
    NSError *error;
    if (![task launchAndReturnError:&error] && interactive) [self prompt:@"未能启动同步" body:error.localizedDescription buttons:@[@"好"]];
}
- (void)resumeSync {
    if (self.timer) return;
    [self cloud:@"sync" interactive:NO];
    [self launchPhoneWeb:NO resume:YES];
    self.timer = [NSTimer scheduledTimerWithTimeInterval:120 repeats:YES block:^(NSTimer *unused){
        [self cloud:@"sync" interactive:NO]; [self launchPhoneWeb:NO resume:YES];
    }];
}
- (void)phoneWeb:(id)sender {
    if (self.webTask.running && self.webOrigin.length) { [self copyPhoneURL:nil]; return; }
    if ([self prompt:@"开启 iPhone 外出编辑？" body:@"通过你自行配置的 HTTPS 域名和服务器安全转发到这台 Mac。iPhone 在蜂窝网络下也可登录并修改同一份日程，数据库和访问密钥仍保存在 Mac。Mac 需保持联网、唤醒并运行助手。" buttons:@[@"开启",@"取消"]] != NSAlertFirstButtonReturn) return;
    [self launchPhoneWeb:YES resume:NO];
}
- (void)launchPhoneWeb:(BOOL)interactive resume:(BOOL)resume {
    if (self.webTask.running) return;
    NSTask *task = [self task:resume ? @[@"phone-web/serve.mjs",@"start",@"--resume"] : @[@"phone-web/serve.mjs",@"start"]];
    NSPipe *output = NSPipe.pipe, *errors = NSPipe.pipe;
    task.standardOutput = output; task.standardError = errors;
    self.webTask = task;
    NSMutableData *buffer = NSMutableData.data;
    output.fileHandleForReading.readabilityHandler = ^(NSFileHandle *handle) {
        NSData *bytes = handle.availableData;
        if (!bytes.length) { handle.readabilityHandler = nil; return; }
        [buffer appendData:bytes];
        if (buffer.length > 16384) { handle.readabilityHandler = nil; return; }
        if (((const uint8_t *)buffer.bytes)[buffer.length-1] != '\n') return;
        NSDictionary *record = [NSJSONSerialization JSONObjectWithData:buffer options:0 error:nil];
        if (![record[@"ready"] boolValue]) return;
        handle.readabilityHandler = nil;
        dispatch_async(dispatch_get_main_queue(), ^{
            if (task != self.webTask) return;
            self.webOrigin = record[@"origin"];
            if (interactive) [self copyPhoneURL:nil];
        });
    };
    task.terminationHandler = ^(NSTask *finished) {
        NSData *bytes = [errors.fileHandleForReading readDataToEndOfFile];
        NSString *detail = [[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding] ?: @"请检查服务器连接配置和网络。";
        dispatch_async(dispatch_get_main_queue(), ^{
            if (task != self.webTask) return;
            self.webOrigin = nil; self.webTask = nil;
            if (interactive && finished.terminationStatus != 0) [self prompt:@"手机网页尚未接通" body:detail buttons:@[@"好"]];
        });
    };
    NSError *error;
    if (![task launchAndReturnError:&error] && interactive) [self prompt:@"未能启动手机网页" body:error.localizedDescription buttons:@[@"好"]];
}
- (void)copyPhoneURL:(id)sender {
    if (!self.webTask.running || !self.webOrigin.length) {
        [self prompt:@"手机网页尚未连接" body:@"请先选择「开启手机网页编辑…」。" buttons:@[@"好"]]; return;
    }
    [NSPasteboard.generalPasteboard clearContents];
    [NSPasteboard.generalPasteboard setString:self.webOrigin forType:NSPasteboardTypeString];
    [self prompt:@"已复制手机网页地址" body:@"在 iPhone Safari 打开地址。首次使用时，Mac 菜单的「复制手机登录口令」可取得本机工作台口令；在自己的手机登录页粘贴后即可编辑。小组件的编辑链接会随 iCloud 更新。" buttons:@[@"好"]];
}
- (void)copyPhonePassword:(id)sender {
    NSTask *task = [self task:@[@"server/credentials.mjs",@"password"]];
    NSPipe *pipe = NSPipe.pipe; task.standardOutput = pipe;
    task.standardError = NSFileHandle.fileHandleWithNullDevice;
    NSError *error;
    if (![task launchAndReturnError:&error]) { [self prompt:@"未能复制登录口令" body:error.localizedDescription buttons:@[@"好"]]; return; }
    NSData *bytes = [pipe.fileHandleForReading readDataToEndOfFile]; [task waitUntilExit];
    if (task.terminationStatus != 0) { [self prompt:@"未能复制登录口令" body:@"请确认 Mac 助手已启动。" buttons:@[@"好"]]; return; }
    NSString *value = [[[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    [NSPasteboard.generalPasteboard clearContents]; [NSPasteboard.generalPasteboard setString:value forType:NSPasteboardTypeString];
    [self prompt:@"已复制手机登录口令" body:@"仅在自己的日程登录网页中粘贴，登录后浏览器会记住会话。无需把口令发送到聊天。" buttons:@[@"好"]];
}
- (void)disablePhoneWeb:(id)sender {
    if ([self prompt:@"关闭手机网页编辑？" body:@"将停止外网入口并移除小组件里的网页链接，Mac 本机网页和日程摘要仍可使用。" buttons:@[@"关闭",@"取消"]] != NSAlertFirstButtonReturn) return;
    NSTask *task = [self task:@[@"phone-web/serve.mjs",@"disable"]];
    task.standardOutput = NSFileHandle.fileHandleWithNullDevice; task.standardError = NSFileHandle.fileHandleWithNullDevice;
    NSTask *active = self.webTask;
    task.terminationHandler = ^(NSTask *finished) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (finished.terminationStatus != 0) {
                [self prompt:@"尚未关闭手机网页" body:@"关闭设置未能保存，外网入口可能仍在运行。请稍后再试。" buttons:@[@"好"]];
                return;
            }
            if (active == self.webTask) {
                self.webOrigin = nil;
                if (active.running) [active terminate];
            }
            [self prompt:@"已关闭手机网页" body:@"关闭设置已保存，已请求停止外网连接并移除小组件编辑链接。" buttons:@[@"好"]];
        });
    };
    NSError *error;
    if (![task launchAndReturnError:&error]) [self prompt:@"未能关闭手机网页" body:error.localizedDescription buttons:@[@"好"]];
}
- (void)copyPairing {
    if (!self.pairingCode.length) return;
    [NSPasteboard.generalPasteboard clearContents];
    [NSPasteboard.generalPasteboard setString:self.pairingCode forType:NSPasteboardTypeString];
    [self prompt:@"已复制局域网配对码" body:@"打开 iPhone 原生日程助手，在连接设置中粘贴。iPhone 和 Mac 需处在彼此可达的同一局域网。" buttons:@[@"好"]];
}
- (void)nativePhone:(id)sender {
    if (self.lan.running) { [self copyPairing]; return; }
    if ([self prompt:@"打开原生 iPhone App 的只读连接？" body:@"在本机局域网地址提供 HTTPS 小组件数据，供持有配对码的设备读取。在菜单中可停止服务。" buttons:@[@"打开并复制配对码",@"取消"]] != NSAlertFirstButtonReturn) return;
    NSTask *task = [self task:@[@"lan/serve.mjs",@"start"]];
    NSPipe *pipe = NSPipe.pipe; task.standardOutput = pipe;
    NSPipe *err = NSPipe.pipe; task.standardError = err; self.lan = task;
    NSMutableData *buffer = [NSMutableData data];
    pipe.fileHandleForReading.readabilityHandler = ^(NSFileHandle *handle) {
        NSData *bytes = handle.availableData; if (!bytes.length) { handle.readabilityHandler = nil; return; }
        [buffer appendData:bytes];
        if(buffer.length > 16384){handle.readabilityHandler = nil; return;}
        if (((const uint8_t *)buffer.bytes)[buffer.length-1] != '\n') return;
        NSDictionary *config = [NSJSONSerialization JSONObjectWithData:buffer options:0 error:nil];
        handle.readabilityHandler = nil;
        dispatch_async(dispatch_get_main_queue(), ^{
            if (task == self.lan && [config[@"ready"] boolValue]) {
                self.pairingCode = config[@"pairingCode"]; [self copyPairing];
            }
        });
    };
    task.terminationHandler = ^(NSTask *finished) {
        NSData *data = [err.fileHandleForReading readDataToEndOfFile];
        dispatch_async(dispatch_get_main_queue(), ^{
            if (finished != self.lan) return;
            self.pairingCode = nil; self.lan = nil;
            if(finished.terminationStatus!=0) [self prompt:@"只读连接未启动" body:[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] ?: @"请检查 Wi-Fi 连接后再试。" buttons:@[@"好"]];
        });
    };
    NSError *error;
    if (![task launchAndReturnError:&error]) [self prompt:@"未能启动局域网连接" body:error.localizedDescription buttons:@[@"好"]];
}
- (void)endLAN:(id)sender {
    NSTask *running = self.lan;
    self.lan = nil; self.pairingCode = nil;
    if(running.running) [running terminate];
}
- (void)stop { [self.timer invalidate]; self.timer = nil; [self endLAN:nil]; if(self.webTask.running) [self.webTask terminate]; }
- (void)handleWidgetURL:(NSURL *)url {
    NSURLComponents *parts = [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO];
    if (![parts.scheme isEqual:@"dayfold-planner"] || parts.path.length || parts.fragment || parts.user || parts.password || parts.port || parts.queryItems.count!=1) return;
    NSURLQueryItem *field = parts.queryItems.firstObject;
    if ([parts.host isEqual:@"widget-day"] && [field.name isEqual:@"day"]) {
        NSString *day = field.value;
        if (![day isEqual:@"today"] && (!day || day.length != 10 ||
            [day rangeOfString:@"^[0-9]{4}-[0-9]{2}-[0-9]{2}$" options:NSRegularExpressionSearch].location == NSNotFound)) return;
        NSURL *path = [self.support URLByAppendingPathComponent:@"mac-widget-day.json"];
        NSDictionary *choice = @{@"day":day, @"selectedAt":@(NSDate.date.timeIntervalSince1970)};
        NSData *json = [NSJSONSerialization dataWithJSONObject:choice options:0 error:nil];
        NSError *error;
        if ([json writeToURL:path options:NSDataWritingAtomic error:&error]) DayfoldReloadWidgets();
        else [self prompt:@"未能切换日期" body:error.localizedDescription buttons:@[@"好"]];
        return;
    }
    if (![parts.host isEqual:@"pair-widget"]) return;
    NSString *fp = field.value;
    if (![field.name isEqual:@"fingerprint"] || fp.length!=64 || [fp rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"] invertedSet]].location!=NSNotFound) return;
    NSString *body = [NSString stringWithFormat:@"请确认桌面小组件显示的编号为 %@。允许后，这个小组件可读取日程。", [fp substringToIndex:8]];
    if ([self prompt:@"配对 Mac 小组件" body:body buttons:@[@"允许读取",@"取消"]] != NSAlertFirstButtonReturn) return;
    NSTask *grant = [self task:@[@"desktop/widget/grant.mjs",fp]];
    grant.standardOutput = NSFileHandle.fileHandleWithNullDevice;
    grant.standardError = NSFileHandle.fileHandleWithNullDevice;
    NSError *error;
    if (![grant launchAndReturnError:&error]) { [self prompt:@"配对失败" body:error.localizedDescription buttons:@[@"好"]]; return; }
    [grant waitUntilExit];
    if (grant.terminationStatus==0) DayfoldReloadWidgets();
    else [self prompt:@"配对失败" body:@"请再次点按小组件并核对编号。" buttons:@[@"好"]];
}
@end
