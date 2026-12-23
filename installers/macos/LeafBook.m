#import <Cocoa/Cocoa.h>
#import <dispatch/dispatch.h>

static BOOL useChinese(void) {
    NSString *locale = NSLocale.preferredLanguages.firstObject ?: NSLocale.currentLocale.localeIdentifier;
    NSString *language = [NSLocale componentsFromLocaleIdentifier:locale][NSLocaleLanguageCode];
    return [language isEqualToString:@"zh"] || [language isEqualToString:@"cmn"];
}

// Drain stderr while the service runs. Keep only a short diagnostic in memory.
static NSString *readDiagnostic(NSFileHandle *stream) {
    NSMutableData *tail = [NSMutableData data];
    const NSUInteger limit = 4096;
    for (;;) {
        @autoreleasepool {
            NSData *chunk = stream.availableData;
            if (!chunk.length) break;
            [tail appendData:chunk];
            if (tail.length > limit) {
                [tail replaceBytesInRange:NSMakeRange(0, tail.length - limit) withBytes:NULL length:0];
            }
        }
    }
    return [[NSString alloc] initWithData:tail encoding:NSUTF8StringEncoding];
}

@interface LeafBookDelegate : NSObject <NSApplicationDelegate>
@end

@implementation LeafBookDelegate {
    NSMutableSet<NSTask *> *_tasks;
    BOOL _quitting;
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    _tasks = [NSMutableSet set];
    NSMenu *bar = [NSMenu new];
    NSMenuItem *item = [NSMenuItem new];
    [bar addItem:item];
    NSMenu *menu = [[NSMenu alloc] initWithTitle:@"LeafBook"];
    item.submenu = menu;
    BOOL zh = useChinese();
    [menu addItemWithTitle:(zh ? @"打开书库" : @"Open Library") action:@selector(openLibrary:) keyEquivalent:@"o"].target = self;
    [menu addItem:NSMenuItem.separatorItem];
    [menu addItemWithTitle:(zh ? @"退出 LeafBook" : @"Quit LeafBook") action:@selector(terminate:) keyEquivalent:@"q"];
    NSApp.mainMenu = bar;
    [self openLibrary:nil];
}

- (void)showError:(NSString *)details {
    NSAlert *alert = [NSAlert new];
    alert.alertStyle = NSAlertStyleCritical;
    BOOL zh = useChinese();
    alert.messageText = zh ? @"无法打开 LeafBook 书库" : @"LeafBook couldn’t open your library";
    alert.informativeText = details.length ? details : (zh ? @"本地服务意外退出。请重新打开 LeafBook。"
                                                       : @"The local service stopped unexpectedly. Please reopen LeafBook.");
    [alert addButtonWithTitle:(zh ? @"好" : @"OK")];
    if (@available(macOS 14.0, *)) [NSApp activate];
    else [NSApp activateIgnoringOtherApps:YES];
    [alert runModal];
}

- (void)taskEnded:(NSTask *)task diagnostic:(NSString *)diagnostic {
    [_tasks removeObject:task];
    if (_quitting) {
        if (!_tasks.count) [NSApp replyToApplicationShouldTerminate:YES];
        return;
    }
    if (task.terminationReason != NSTaskTerminationReasonExit || task.terminationStatus != 0) {
        [self showError:diagnostic];
    }
    // A launcher that found an existing library opens the browser and exits normally.
    if (!_tasks.count) [NSApp terminate:nil];
}

- (void)openLibrary:(id)sender {
    // Allow one reopen request alongside the server. Either launch can win the library lock.
    if (_quitting || _tasks.count >= 2 || NSApp.modalWindow) return;
    NSURL *payload = [NSBundle.mainBundle.resourceURL URLByAppendingPathComponent:@"payload" isDirectory:YES];
    NSTask *task = [NSTask new];
    // Finder can launch an app without the shell's locale variables.
    NSMutableDictionary *environment = [NSProcessInfo.processInfo.environment mutableCopy];
    if (![environment[@"LANG"] length]) environment[@"LANG"] = useChinese() ? @"zh_CN.UTF-8" : @"en_US.UTF-8";
    task.environment = environment;
    task.currentDirectoryURL = payload;
    task.executableURL = [payload URLByAppendingPathComponent:@"runtime/node"];
    task.arguments = @[@"--no-warnings=ExperimentalWarning",
                       [payload URLByAppendingPathComponent:@"launcher.mjs"].path];
    task.standardOutput = NSFileHandle.fileHandleWithNullDevice;
    NSPipe *errors = [NSPipe pipe];
    task.standardError = errors;
    NSError *error = nil;
    if (![task launchAndReturnError:&error]) {
        [self showError:error.localizedDescription];
        if (!_tasks.count) [NSApp terminate:nil];
        return;
    }
    [_tasks addObject:task];
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        NSString *diagnostic = readDiagnostic(errors.fileHandleForReading);
        [task waitUntilExit];
        dispatch_async(dispatch_get_main_queue(), ^{
            [self taskEnded:task diagnostic:diagnostic];
        });
    });
}

- (BOOL)applicationShouldHandleReopen:(NSApplication *)sender hasVisibleWindows:(BOOL)flag {
    [self openLibrary:sender];
    return NO;
}

- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender {
    if (!_tasks.count) return NSTerminateNow;
    if (_quitting) return NSTerminateLater;
    _quitting = YES;
    for (NSTask *task in _tasks) {
        if (task.running) [task terminate];
    }
    return NSTerminateLater;
}

@end

int main(void) {
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        static LeafBookDelegate *delegate;
        delegate = [LeafBookDelegate new];
        app.delegate = delegate;
        [app run];
    }
    return 0;
}
