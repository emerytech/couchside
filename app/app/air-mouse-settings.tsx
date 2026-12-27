import { withForeverUnlock } from '@/components/Gated';
import { useEffect, useState } from 'react';
import { Stack, router } from 'expo-router';
import { Keyboard, Pressable, ScrollView, Switch, Text, View } from 'react-native';
import { useTheme } from '@/lib/theme';
import { setPref, usePref } from '@/lib/prefs';
import { isWindowsAgent } from '@/lib/setupPhase';
import { useBoxes, useSettings } from '@/lib/SettingsContext';
import { api } from '@/lib/api';
import { useLockOrientation } from '@/hooks/useLockOrientation';
function AirMouseSettings() {
  useEffect(() => { Keyboard.dismiss(); }, []);
  const t = useTheme(), {settings} = useSettings();
  const { activeBox } = useBoxes();
  const enabled=usePref('airMouseEnabled'),large=usePref('airMouseLargeCursor'),speed=usePref('airMouseSpeed'),cursorSize=usePref('airMouseCursorSize'),shake=usePref('airMouseShake'),fling=usePref('cursorFling'),flingDistance=usePref('cursorFlingDistance');
  const [message,setMessage]=useState(''),[busy,setBusy]=useState(false);
  useLockOrientation('portrait');
  const row={padding:16,borderRadius:14,borderWidth:1,borderColor:t.cardBorder,backgroundColor:t.card};
  return <><Stack.Screen options={{title:'Air Mouse preferences',headerBackTitle:'Back'}}/><ScrollView style={{flex:1,backgroundColor:t.bg}} contentContainerStyle={{padding:18,gap:16,paddingBottom:50}}>
    <Text style={{color:t.text,fontSize:24,fontWeight:'700'}}>Air Mouse</Text>
    <Text style={{color:t.textDim}}>Point the top of your phone toward the TV with its screen facing up. Use Air Mouse for broad movement, then touch the pad for fine control. Gyro waits while you touch and resumes after release.</Text>
    <View style={[row,{flexDirection:'row',alignItems:'center',justifyContent:'space-between'}]}><View style={{flex:1}}><Text style={{color:t.text}}>Start on in Mouse mode</Text><Text style={{color:t.textDim,fontSize:12}}>Pauses in menus and stops in the background. Mouse mode stays upright.</Text></View><Switch trackColor={{false:t.inset,true:t.blue}} thumbColor="#f8fafc" ios_backgroundColor={t.inset} accessibilityLabel="Start Air Mouse on" value={enabled} onValueChange={v=>{void setPref('airMouseEnabled',v);}}/></View>
    <View style={row}><Text style={{color:t.text,marginBottom:12}}>Pointing speed</Text><View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{([['Slow',.25],['Normal',1],['Fast',1.5]] as const).map(([name,v])=><Pressable key={name} accessibilityRole="radio" accessibilityState={{checked:speed===v}} onPress={()=>{void setPref('airMouseSpeed',v);}} style={{minHeight:44,padding:12,borderRadius:10,backgroundColor:speed===v?t.blue:t.inset}}><Text style={{color:speed===v?t.onAccent:t.text}}>{name}</Text></Pressable>)}</View></View>
    <View style={[row,{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:12}]}><View style={{flex:1}}><Text style={{color:t.text}}>Touchpad cursor fling</Text><Text style={{color:t.textDim,fontSize:12}}>A quick one-finger swipe glides after release. Touch the pad again to stop. Does not affect Air Mouse or scrolling.</Text></View><Switch trackColor={{false:t.inset,true:t.blue}} thumbColor="#f8fafc" ios_backgroundColor={t.inset} accessibilityLabel="Touchpad cursor fling" value={fling} onValueChange={v=>{void setPref('cursorFling',v);}}/></View>
    <View style={row}><Text style={{color:t.text,marginBottom:12}}>Fling distance</Text><View accessibilityRole="radiogroup" style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{([['Short',1],['Medium',2],['Long',4]] as const).map(([name,v])=><Pressable key={name} accessibilityLabel={'Fling distance '+name} accessibilityRole="radio" accessibilityState={{checked:flingDistance===v}} onPress={()=>{void setPref('cursorFlingDistance',v);}} style={{minHeight:44,padding:12,borderRadius:10,backgroundColor:flingDistance===v?t.blue:t.inset}}><Text style={{color:flingDistance===v?t.onAccent:t.text}}>{name}</Text></Pressable>)}</View><Text style={{color:t.textDim,fontSize:12,marginTop:8}}>Choose how far a fast swipe glides. Touch the pad again to stop immediately.</Text></View>
    {isWindowsAgent(activeBox?.version) ? (
      <Text style={{color:t.textDim}}>Air Mouse uses your Windows pointer size. Adjust it on your PC in Settings → Accessibility → Mouse pointer and touch.</Text>
    ) : <>
    <View style={row}><View style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between'}}><Text style={{color:t.text}}>Larger cursor (preview)</Text><Switch trackColor={{false:t.inset,true:t.blue}} thumbColor="#f8fafc" ios_backgroundColor={t.inset} accessibilityLabel="Larger Air Mouse cursor" value={large} onValueChange={v=>{void setPref('airMouseLargeCursor',v);}}/></View><Text style={{color:t.textDim,fontSize:12}}>Makes the cursor easier to spot on supported boxes. Some games manage their own cursor; TV cursors keep their own size. The normal size returns when Air Mouse stops.</Text></View>
    <View style={row}><Text style={{color:t.text,marginBottom:12}}>Cursor size</Text><View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{([['Large',128],['XL',192],['XXL',256]] as const).map(([name,v])=><Pressable key={name} accessibilityRole="radio" accessibilityState={{checked:cursorSize===v}} onPress={()=>{void setPref('airMouseCursorSize',v);}} style={{minHeight:44,padding:12,borderRadius:10,backgroundColor:cursorSize===v?t.blue:t.inset}}><Text style={{color:cursorSize===v?t.onAccent:t.text}}>{name}</Text></Pressable>)}</View></View>
    <View style={row}><View style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between'}}><Text style={{color:t.text}}>Shake to find pointer</Text><Switch trackColor={{false:t.inset,true:t.blue}} thumbColor="#f8fafc" ios_backgroundColor={t.inset} accessibilityLabel="Shake to enlarge pointer" value={shake} onValueChange={v=>{void setPref('airMouseShake',v);}}/></View><Text style={{color:t.textDim,fontSize:12}}>A quick shake briefly boosts the pointer to XXL. Shake motion does not move the cursor. Requires the larger-cursor option on a supported box.</Text></View>
    </>}
    <Pressable style={row} accessibilityRole="button" disabled={busy} onPress={()=>{setBusy(true);void api.airMouseShow(settings).then(()=>{router.replace('/pad');},()=>setMessage('Could not open setup. Check the selected box and agent version.')).finally(()=>setBusy(false));}}><Text style={{color:t.blue,fontWeight:'700'}}>{busy?'Opening setup…':'Four-target setup on box'}</Text><Text style={{color:t.textDim,fontSize:12}}>Aim at each target and use Click on the Mouse toolbar to confirm.</Text></Pressable>
    {!!message&&<Text style={{color:t.textDim}}>{message}</Text>}
  </ScrollView></>;
}

export default withForeverUnlock(AirMouseSettings);
