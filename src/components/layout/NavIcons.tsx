import React from 'react';
import {
  LayoutDashboard,
  ShoppingCart,
  Package,
  FileText,
  Users,
  Truck,
  Bell,
  BookOpen,
  ClipboardList,
  BarChart3,
  CreditCard,
  Settings,
  ShieldCheck,
} from 'lucide-react';
import type { NavDestinationId } from '../../domain/navigation.ts';

export const NavDestinationIcon: React.FC<{ id: NavDestinationId; className?: string }> = ({
  id,
  className = 'w-4 h-4',
}) => {
  switch (id) {
    case 'home':
      return <LayoutDashboard className={className} />;
    case 'pos':
      return <ShoppingCart className={className} />;
    case 'inventory':
      return <Package className={className} />;
    case 'sales':
      return <FileText className={className} />;
    case 'customers':
      return <Users className={className} />;
    case 'purchases':
      return <Truck className={className} />;
    case 'alerts':
      return <Bell className={className} />;
    case 'catalogue':
      return <BookOpen className={className} />;
    case 'scheduleH':
      return <ClipboardList className={className} />;
    case 'zenshield':
      return <ShieldCheck className={className} />;
    case 'reports':
      return <BarChart3 className={className} />;
    case 'billing':
      return <CreditCard className={className} />;
    case 'settings':
      return <Settings className={className} />;
    case 'admin':
      return <ShieldCheck className={className} />;
  }
};
