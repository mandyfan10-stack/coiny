import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useNotificationNavigation } from '../../src/hooks/useNotificationNavigation';

const fetchChats = async () => window.__notifications.confirmed;
function Fixture() {
  const [currentUser, setUser] = useState(null);
  const [chats, setChats] = useState([]);
  const [activeChatId, setActiveChatId] = useState(null);
  useNotificationNavigation({ currentUser, chats, setActiveChatId, fetchChats });
  window.__notifications = { ...window.__notifications, setUser, setChats, activeChatId, currentUser };
  return <output>{activeChatId || 'none'}</output>;
}

createRoot(document.getElementById('root')).render(<Fixture />);
