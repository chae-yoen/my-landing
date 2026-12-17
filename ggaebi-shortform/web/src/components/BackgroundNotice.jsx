import React, { useState } from 'react';
import { canAskPush, getNotifyPref, setNotifyPref, pushSupported, isIos, isStandalone } from '../push.js';

/** '다른 앱 써도 돼요' 안내 + 다 되면 휴대폰 알림 받기 체크 (렌더링 버튼 아래) */
export default function BackgroundNotice({ what = '렌더링' }) {
  const [on, setOn] = useState(getNotifyPref);
  return (
    <>
      {canAskPush() && <label className="check small"><input type="checkbox" checked={on} onChange={(e) => { setOn(e.target.checked); setNotifyPref(e.target.checked); }} /> 🔔 {what} 다 되면 휴대폰 알림 받기</label>}
      {!pushSupported() && isIos() && !isStandalone() && <div className="hint">🔔 아이폰은 <b>홈 화면에 추가한 앱</b>으로 열면 완성 알림을 받을 수 있어요.</div>}
      <div className="hint">📱 {what}하는 동안 다른 앱을 써도 돼요. 영상은 서버에서 계속 만들어지고, 앱을 다시 열면 진행 상황이 그대로 보여요.</div>
    </>
  );
}
