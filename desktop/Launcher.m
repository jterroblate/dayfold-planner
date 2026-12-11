#import <Cocoa/Cocoa.h>
#import "WidgetMenu.h"

@interface PlannerLauncher : NSObject <NSApplicationDelegate>
@property(nonatomic,strong) NSTask *service;
@property(nonatomic,strong) NSStatusItem *status;
@property(nonatomic,strong) NSMutableData *output;
@property(nonatomic,strong) NSURL *support;
@property(nonatomic,strong) NSURL *runtime;
@property(nonatomic) BOOL ready;
@property(nonatomic) BOOL quitting;
@property(nonatomic,strong) DayfoldWidgetMenu *widgets;
@property(nonatomic,strong) NSArray<NSURL *> *pendingURLs;
@end

@implementation PlannerLauncher
- (NSTask *)taskFor:(NSArray<NSString *> *)arguments {
    NSTask *task = [NSTask new];
    task.executableURL = [self.runtime URLByAppendingPathComponent:@"bin/node"];
    task.currentDirectoryURL = self.runtime;
    task.arguments = arguments;
    NSMutableDictionary *environment = NSProcessInfo.processInfo.environment.mutableCopy;
    environment[@"PLANNER_DATA_DIR"] = self.support.path;
    environment[@"PLANNER_PARENT_PID"] = @(NSProcessInfo.processInfo.processIdentifier).stringValue;
    environment[@"HOST"] = @"127.0.0.1";
    environment[@"PORT"] = @"4173";
    task.environment = environment;
    return task;
}
- (void)alert:(NSString *)message {
    NSAlert *alert = [NSAlert new];
    alert.messageText = @"个人日程助手";
    alert.informativeText = message;
    [NSApp activateIgnoringOtherApps:YES];
    [alert runModal];
}
- (void)openPlanner:(id)sender {
    if (!self.ready || !self.service.running) return;
    NSTask *open = [self taskFor:@[@"server/open.mjs"]];
    NSError *error;
    if (![open launchAndReturnError:&error]) [self alert:error.localizedDescription];
}
- (void)copyCredential:(NSMenuItem *)sender {
    NSTask *task = [self taskFor:@[@"server/credentials.mjs", sender.representedObject]];
    NSPipe *pipe = [NSPipe pipe]; task.standardOutput = pipe;
    NSError *error;
    if (![task launchAndReturnError:&error]) { [self alert:error.localizedDescription]; return; }
    NSData *bytes = [pipe.fileHandleForReading readDataToEndOfFile];
    [task waitUntilExit];
    if (task.terminationStatus != 0) { [self alert:@"读取密钥失败。"]; return; }
    NSString *key = [[[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    [NSPasteboard.generalPasteboard clearContents];
    [NSPasteboard.generalPasteboard setString:key forType:NSPasteboardTypeString];
}
- (void)copyConnector:(id)sender {
    NSString *path = [[self.runtime URLByAppendingPathComponent:@"desktop-mcp"] path];
    NSString *quoted = [path stringByReplacingOccurrencesOfString:@"'" withString:@"'\"'\"'"];
    NSString *command = [NSString stringWithFormat:@"codex mcp add personal-planner -- '%@'",quoted];
    [NSPasteboard.generalPasteboard clearContents];
    [NSPasteboard.generalPasteboard setString:command forType:NSPasteboardTypeString];
}
- (void)showData:(id)sender { [NSWorkspace.sharedWorkspace openURL:self.support]; }
- (void)add:(NSString *)label action:(SEL)selector menu:(NSMenu *)menu {
    NSMenuItem *item = [menu addItemWithTitle:label action:selector keyEquivalent:@""];
    item.target = self;
}
- (void)quit:(id)sender { [NSApp terminate:nil]; }
- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    NSURL *appSupport = [NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject;
    self.support = [appSupport URLByAppendingPathComponent:@"DayfoldPlanner" isDirectory:YES];
    self.runtime = [NSBundle.mainBundle.resourceURL URLByAppendingPathComponent:@"runtime" isDirectory:YES];
    self.status = [NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
    self.status.button.image = [NSImage imageWithSystemSymbolName:@"calendar" accessibilityDescription:@"个人日程助手"];
    self.status.button.toolTip = @"个人日程助手";
    NSMenu *menu = [NSMenu new];
    [self add:@"打开个人日程" action:@selector(openPlanner:) menu:menu];
    self.widgets = [[DayfoldWidgetMenu alloc] initWithRuntime:self.runtime support:self.support];
    [menu addItemWithTitle:@"小组件" action:nil keyEquivalent:@""].submenu = self.widgets.menu;
    [self add:@"复制 Codex 接入命令" action:@selector(copyConnector:) menu:menu];
    [self add:@"复制 Agent 密钥" action:@selector(copyCredential:) menu:menu];
    menu.itemArray.lastObject.representedObject = @"token";
    [self add:@"复制小组件只读密钥" action:@selector(copyCredential:) menu:menu];
    menu.itemArray.lastObject.representedObject = @"widget-token";
    [self add:@"打开数据文件夹" action:@selector(showData:) menu:menu];
    [menu addItem:NSMenuItem.separatorItem];
    [self add:@"退出个人日程助手" action:@selector(quit:) menu:menu];
    self.status.menu = menu;
    self.service = [self taskFor:@[@"server/index.mjs"]];
    self.output = [NSMutableData new];
    NSPipe *pipe = [NSPipe pipe]; self.service.standardOutput = pipe; self.service.standardError = pipe;
    __weak PlannerLauncher *weak = self;
    pipe.fileHandleForReading.readabilityHandler = ^(NSFileHandle *handle) {
        NSData *data = handle.availableData;
        if (!data.length) { handle.readabilityHandler = nil; return; }
        dispatch_async(dispatch_get_main_queue(), ^{
            PlannerLauncher *owner = weak;
            [owner.output appendData:data];
            NSString *output = [[NSString alloc] initWithData:owner.output encoding:NSUTF8StringEncoding];
            if (!owner.ready && [output containsString:@"http://127.0.0.1:4173"]) {
                owner.ready = YES; [owner.widgets resumeSync];
                NSArray<NSURL *> *queued = owner.pendingURLs;
                owner.pendingURLs = nil;
                if (queued.count) [owner application:NSApp openURLs:queued];
                else if (![NSProcessInfo.processInfo.arguments containsObject:@"--agent-only"]) [owner openPlanner:nil];
            }
            if (owner.output.length > 16000) [owner.output setLength:0];
        });
    };
    self.service.terminationHandler = ^(NSTask *task) {
        dispatch_async(dispatch_get_main_queue(), ^{
            PlannerLauncher *owner = weak;
            if (!owner || owner.quitting) return;
            NSString *message = [[NSString alloc] initWithData:owner.output encoding:NSUTF8StringEncoding] ?: @"";
            [owner alert:[@"本地服务已停止。如有其他开发实例占用 4173 端口，请退出后重新打开应用。\n" stringByAppendingString:message]];
            [NSApp terminate:nil];
        });
    };
    NSError *error;
    if (![self.service launchAndReturnError:&error]) { [self alert:error.localizedDescription]; [NSApp terminate:nil]; }
}
- (void)application:(NSApplication *)application openURLs:(NSArray<NSURL *> *)urls {
    if (!self.ready) { self.pendingURLs = [(self.pendingURLs ?: @[]) arrayByAddingObjectsFromArray:urls]; return; }
    for (NSURL *url in urls) {
        if ([url.absoluteString isEqual:@"dayfold-planner://open"]) [self openPlanner:nil];
        else [self.widgets handleWidgetURL:url];
    }
}
- (BOOL)applicationShouldHandleReopen:(NSApplication *)sender hasVisibleWindows:(BOOL)visible { [self openPlanner:nil]; return YES; }
- (void)applicationWillTerminate:(NSNotification *)notification { self.quitting = YES; [self.widgets stop]; if(self.service.running) { [self.service terminate]; [self.service waitUntilExit]; } }
@end

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        __attribute__((objc_precise_lifetime)) PlannerLauncher *launcher = [PlannerLauncher new];
        app.delegate = launcher;
        [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
        [app run];
    }
    return 0;
}
