package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Foundation -framework CFNetwork
#import <Foundation/Foundation.h>
#import <CFNetwork/CFNetwork.h>
#include <stdlib.h>

// CFNetwork applies the system exceptions and orders proxies for this URL.
// HTTPS here means an HTTP CONNECT tunnel, not TLS to the proxy itself.
static char *updateProxy(const char *target) {
 @autoreleasepool {
  NSDictionary *settings = [(NSDictionary *)CFNetworkCopySystemProxySettings() autorelease];
  NSURL *url = [NSURL URLWithString:[NSString stringWithUTF8String:target]];
  if (!settings || !url) return NULL;
  NSString *key = [url.scheme isEqualToString:@"https"] ? @"HTTPSEnable" : @"HTTPEnable";
  if (![settings[key] boolValue] && ![settings[@"SOCKSEnable"] boolValue]) return NULL;
  NSArray *routes = [(NSArray *)CFNetworkCopyProxiesForURL((CFURLRef)url, (CFDictionaryRef)settings) autorelease];
  for (NSDictionary *route in routes) {
   NSString *type = route[(NSString *)kCFProxyTypeKey];
   if ([type isEqual:(NSString *)kCFProxyTypeNone]) return strdup("");
   BOOL socks = [type isEqual:(NSString *)kCFProxyTypeSOCKS];
   if (!socks && ![type isEqual:(NSString *)kCFProxyTypeHTTP] && ![type isEqual:(NSString *)kCFProxyTypeHTTPS]) continue;
   NSString *host = route[(NSString *)kCFProxyHostNameKey];
   NSNumber *port = route[(NSString *)kCFProxyPortNumberKey];
   if (!host.length || !port) continue;
   NSURLComponents *proxy = [[NSURLComponents new] autorelease];
   proxy.scheme = socks ? @"socks5" : @"http";
   proxy.host = host;
   proxy.port = port;
   if (proxy.string) return strdup(proxy.string.UTF8String);
  }
  return NULL;
 }
}
*/
import "C"

import (
	"net/url"
	"unsafe"
)

func systemUpdateProxy(target *url.URL) (string, bool) {
	raw := C.CString(target.String())
	defer C.free(unsafe.Pointer(raw))
	address := C.updateProxy(raw)
	if address == nil {
		return "", false
	}
	defer C.free(unsafe.Pointer(address))
	return C.GoString(address), true
}
